import { APICallError } from "ai"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../../src/project/instance"
import { HelperAgentRegistry } from "../../src/agent/helper-agent-registry"
import { sessionRuntimeFromNativeAgent } from "../../src/agent/session-agent-runtime"
import { createContinuousGoal, resolveGoalOwner } from "../../src/continuous-goal/store"
import { assembleRequestSystemPrompt } from "../../src/session/prompt-assembler"
import { SystemPrompt } from "../../src/session/system"
import { Session } from "../../src/session"
import { Identifier } from "../../src/id/id"
import {
  ProjectMemory,
  ProjectMemoryInvariantError,
  ProtectedProjectMemoryError,
} from "../../src/memory/project-memory"
import { Memory } from "../../src/memory"
import { MemoryChunkTable, MemoryFileTable } from "../../src/memory/memory.sql"
import { Database, eq } from "../../src/storage/db"
import type { Message } from "../../src/session/message"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { MemoryTool } from "../../src/tool/memory"
import { Server } from "../../src/server/server"
import { persistEstablishedTask as persistTask } from "../fixture/engine-task"
import { prepareTaskProcessBinding } from "../../src/engine/task-execution-capsule-binding"
import { EngineService } from "../../src/task-api"
import { Question } from "../../src/question"
import { findInteractionByExternal } from "../../src/engine/store"
import { QuestionRoutes } from "../../src/server/routes/question"
import { Bus } from "../../src/bus"
import { Config } from "../../src/config/config"
import { PermissionAuthority } from "../../src/permission/authority"
import { PermissionRoutes } from "../../src/server/routes/permission"
import { ChannelIngress } from "../../src/channel/ingress"
import { ProjectMemoryOrganizer } from "../../src/memory/project-memory-organizer"
import { Provider } from "../../src/provider/provider"
import type { Provider as ProviderType } from "../../src/provider/provider"
import { EffectiveConfig } from "../../src/config/effective"
import { LLM } from "../../src/session/llm"
import { MemoryInjection } from "../../src/memory/injection"
import { GlobalBus } from "../../src/bus/global"
import { EngineTaskTable } from "../../src/engine/engine.sql"
import { SessionTable } from "../../src/session/session.sql"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"

const model = { providerID: "test", modelID: "project-memory" }
const packageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "project-memory-test",
  version: "2026.08.12.1",
  packageDigest: "b".repeat(64),
}

function organizerModel(): ProviderType.Model {
  return {
    id: model.modelID,
    providerID: model.providerID,
    name: "Project Memory Organizer Test",
    limit: { context: 100_000, input: 90_000, output: 12_000 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    api: { id: model.modelID, url: "https://project-memory.test.invalid", npm: "@ai-sdk/anthropic" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-08-12",
  } as ProviderType.Model
}

async function taskFixture(
  title: string,
  actor: "user" | "mission" = "mission",
  channelBinding?: { platform: "slack"; channel: string; thread: string },
  configOverlay?: Config.Overlay,
) {
  const root = Session.prepareRootNext({
    kind: "root",
    directory: Instance.directory,
    title,
    ...(configOverlay ? { metadata: { configOverlay } } : {}),
  })
  const taskID = Identifier.ascending("task")
  const now = Date.now()
  persistTask({
    taskID,
    rootSession: root,
    now,
    title,
    request: `Create ${title}`,
    productPillar: "work",
    source: "test",
    priority: "normal",
    metadata: { actor },
    channelBinding,
    projectID: Instance.project.id,
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: packageRevision.packageDigest,
      timeCreated: now,
    }),
  })
  return { root, taskID }
}

async function waitFor(check: () => boolean, message: string, timeout = 5_000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(message)
    await Bun.sleep(20)
  }
}

function textOnlyLLMStream(...deltas: string[]) {
  const text = deltas.join("")
  return {
    text: Promise.resolve(text),
    textStream: (async function* () {
      yield* deltas
    })(),
    stream: (async function* () {
      yield { type: "start" as const }
      yield { type: "text-start" as const, id: "text-1" }
      for (const delta of deltas) yield { type: "text-delta" as const, id: "text-1", text: delta }
      yield { type: "text-end" as const, id: "text-1" }
      yield { type: "finish-step" as const, finishReason: "stop" }
      yield { type: "finish" as const }
    })(),
  } as never
}

function permissionInvocation(sessionID: string, suffix: string) {
  return {
    projectID: Instance.project.id,
    sessionID,
    messageID: `msg_memory_permission_${suffix}`,
    toolCallID: `call_memory_permission_${suffix}`,
    providerKind: "builtin" as const,
    providerID: "builtin",
    toolName: "webfetch",
    args: { url: `https://example.test/${suffix}` },
  }
}

async function pendingPermission(sessionID: string, suffix: string) {
  let resolveRequest!: (request: PermissionAuthority.Request) => void
  const asked = new Promise<PermissionAuthority.Request>((resolve) => (resolveRequest = resolve))
  const unsubscribe = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => resolveRequest(properties))
  const execution = PermissionAuthority.authorizeAndExecute(permissionInvocation(sessionID, suffix), async () => "ok")
  const request = await asked
  unsubscribe()
  return { request, execution }
}

function userMessage(sessionID: string, text: string, time: number, extra?: Record<string, unknown>) {
  const info: Message.User = {
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "assistant",
    model,
    time: { created: time },
    extra,
  }
  const part: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: info.id,
    type: "text",
    text,
    kind: "user_content",
    source: "user",
  }
  return { info, parts: [part] }
}

function assistantMessage(sessionID: string, text: string, time: number, parentID: string) {
  const info: Message.Assistant = {
    id: Identifier.ascending("message"),
    sessionID,
    role: "assistant",
    author: "assistant",
    agent: "assistant",
    modelID: model.modelID,
    providerID: model.providerID,
    parentID,
    path: { cwd: Instance.directory, root: Instance.worktree },
    time: { created: time, completed: time },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
  const part: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: info.id,
    type: "text",
    text,
  }
  return { info, parts: [part] }
}

describe("Project MEMORY.MD pending input and organizer document", () => {
  afterEach(async () => {
    Server.resetProjectRoutesAppForTest()
    await resetMemoryDatabase()
  })

  test("a tool-only step leaves room for the originating request alongside its answer", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        using drain = Bus.TestHooks.suppressAutomaticDurableDrain()
        const session = await Session.create({ kind: "assistant", title: "Temporary comparison" })
        const request = (text: string, time: number) => userMessage(session.id, text, time,
          ProjectMemory.userInputExtra({ surface: "test.prompt", literalText: text }))
        const start = request("Compare for this turn only. password=example", 1_000)
        await Session.persistMessage({
          info: start.info,
          parts: [...start.parts, {
            id: Identifier.ascending("part"), sessionID: session.id, messageID: start.info.id,
            type: "file", mime: "text/csv", filename: "counts.csv", url: "file:///private/counts.csv",
          }],
        })
        const step = assistantMessage(session.id, "", 2_000, start.info.id)
        await Session.persistMessage({ info: { ...step.info, finish: "tool-calls" }, parts: [] })
        const result = assistantMessage(session.id, "The two samples agree.", 3_000, start.info.id)
        await Session.persistMessage(result)
        const next = request("Now review the invoice.", 4_000)
        await Session.persistMessage(next)
        await Session.persistMessage(next)
        const entries = ProjectMemory.pending(Instance.project.id)
        expect(entries.map((entry) => entry.occurrenceID)).toEqual([start.info.id, next.info.id])
        expect(entries[1]!.context).toMatchObject([
          {
            messageID: start.info.id, role: "user", text: "Compare for this turn only. password=<redacted>",
            attachments: [{ filename: "counts.csv", mime: "text/csv", reference: "<external-reference-omitted>" }],
          },
          { messageID: result.info.id, role: "assistant", text: "The two samples agree." },
        ])
      },
    })
  })

  test("direct replies preserve authored context and the two evidence slots in chronological order", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        using drain = Bus.TestHooks.suppressAutomaticDurableDrain()
        const session = await Session.create({ kind: "assistant", title: "Project handoff" })
        const start = userMessage(session.id, "Carry the decision forward.", 1_000,
          ProjectMemory.userInputExtra({ surface: "test.prompt", literalText: "Carry the decision forward." }))
        await Session.persistMessage(start)
        const first = assistantMessage(session.id, "Reviewed the invoice.", 2_000, start.info.id)
        const second = assistantMessage(session.id, "Confirm the recipient.", 3_000, start.info.id)
        await Session.persistMessage(first)
        await Session.persistMessage(second)
        const capture = (occurrenceID: string, timeCreated: number) => {
          Database.transaction((db) => ProjectMemory.captureOccurrenceInTransaction(db, {
            occurrenceKind: "interaction_reply", occurrenceID, projectID: Instance.project.id, sessionID: session.id,
            surface: "test.reply", timeCreated, text: "Accounting",
          }))
          return ProjectMemory.pending(Instance.project.id).find((entry) => entry.occurrenceID === occurrenceID)!
            .context.map((item) => item.messageID)
        }
        expect(capture("reply-first", 4_000)).toEqual([first.info.id, second.info.id])
        const action = assistantMessage(session.id, "", 5_000, start.info.id)
        await Session.persistMessage({ info: { ...action.info, finish: "tool-calls" }, parts: [] })
        expect(capture("reply-second", 6_000)).toEqual([start.info.id, second.info.id])
        const another = assistantMessage(session.id, "", 7_000, start.info.id)
        await Session.persistMessage({ info: { ...another.info, finish: "tool-calls" }, parts: [] })
        expect(capture("reply-third", 8_000)).toEqual([start.info.id, another.info.id])
        const followup = userMessage(session.id, "Follow up", 9_000,
          ProjectMemory.userInputExtra({ surface: "test.prompt", literalText: "Follow up" }))
        await Session.persistMessage(followup)
        const current = assistantMessage(session.id, "", 10_000, followup.info.id)
        await Session.persistMessage({ info: { ...current.info, finish: "tool-calls" }, parts: [] })
        const late = assistantMessage(session.id, "Final invoice", 11_000, start.info.id)
        await Session.persistMessage(late)
        expect(capture("reply-fourth", 12_000)).toEqual([current.info.id, late.info.id])
      },
    })
  })

  test("captures trusted turns with two transcript contexts, redaction, replay, rename, and protected access", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const organizerConfigSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue({} as never)
        const session = await Session.create({
          kind: "assistant",
          title: "Chat",
          metadata: { configOverlay: { model: null } },
        })
        const marker = ProjectMemory.userInputExtra({ surface: "test.prompt", literalText: "Initial request" })
        const first = userMessage(session.id, "Initial request", 1_000, marker)
        await Session.persistMessage(first)
        const assistant = assistantMessage(session.id, "Visible answer", 2_000, first.info.id)
        await Session.persistMessage(assistant)
        const runtime = userMessage(session.id, "Durable runtime wake", 3_000)
        const internal = ProjectMemory.captureMessageInTransaction
        await Session.persistMessage(runtime)
        expect(typeof internal).toBe("function")

        const third = userMessage(
          session.id,
          "password=top-secret\nBearer abc.def.ghi\nQk0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
          4_000,
          ProjectMemory.userInputExtra({
            surface: "test.prompt",
            literalText: "password=top-secret\nBearer abc.def.ghi\nQk0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
          }),
        )
        await Session.persistMessage(third)
        await Session.persistMessage(third)

        const renamed = await Session.setTitle({ sessionID: session.id, title: "Renamed conversation" })
        expect(renamed.title).toBe("Renamed conversation")

        const document = ProjectMemory.read(Instance.project.id)
        expect(document).toMatchObject({
          filename: "MEMORY.MD",
          scope: "project",
          pendingCount: 2,
          revision: 0,
          content: "",
        })
        const pendingText = JSON.stringify(ProjectMemory.pending(Instance.project.id))
        expect(pendingText).toContain("Initial request")
        expect(pendingText).toContain("assistant")
        expect(pendingText).toContain("Durable runtime wake")
        expect(pendingText).toContain("password=<redacted>")
        expect(pendingText).toContain("Bearer <redacted>")
        expect(pendingText).toContain("inline_binary_omitted")

        const tool = await MemoryTool.init()
        const context = {
          sessionID: session.id,
          messageID: "msg_project_memory_tool",
          callID: "call_project_memory_tool",
          agent: "build",
          abort: AbortSignal.any([]),
          messages: [],
          metadata: () => {},
          ask: async () => {},
        } as never
        const toolResult = await tool.execute({ action: "project_read" }, context)
        expect(JSON.parse(toolResult.output).document).toEqual(document)

        const response = await Server.App().request("/experimental/project-memory", {
          headers: { "x-opencorvus-directory": project.path },
        })
        if (response.status !== 200) throw new Error(await response.text())
        expect(await response.json()).toMatchObject({
          filename: "MEMORY.MD",
          scope: "project",
          revision: document.revision,
          pendingCount: document.pendingCount,
          content: document.content,
        })

        const ledgerRows = Database.use((db) =>
          db
            .select({
              id: MemoryChunkTable.id,
              file_id: MemoryChunkTable.file_id,
              kind: MemoryFileTable.kind,
            })
            .from(MemoryChunkTable)
            .innerJoin(MemoryFileTable, eq(MemoryFileTable.id, MemoryChunkTable.file_id))
            .all()
            .filter((row) => row.kind === "user_message"),
        )
        expect(ledgerRows).toHaveLength(2)
        expect(ledgerRows.every((row) => row.id.length <= Identifier.MAX_LENGTH)).toBe(true)
        expect(ledgerRows.every((row) => row.file_id.length <= Identifier.MAX_LENGTH)).toBe(true)
        const fileID = ledgerRows[0]!.file_id
        expect(() => Memory.deleteFileInProject({ fileId: fileID, projectId: Instance.project.id })).toThrow(
          ProtectedProjectMemoryError,
        )
        expect(() => Memory.writeChunks(fileID, Instance.project.id, "tampered")).toThrow(ProtectedProjectMemoryError)

        const changed = { ...third, parts: [{ ...third.parts[0]!, text: "Changed replay" }] }
        expect(() => Database.transaction((db) => ProjectMemory.captureMessageInTransaction(db, changed))).toThrow(
          ProjectMemoryInvariantError,
        )

        Database.transaction((db) => {
          const concurrent = ProjectMemory.captureOccurrenceInTransaction(db, {
            occurrenceKind: "interaction_reply",
            occurrenceID: "concurrent-identical",
            projectID: Instance.project.id,
            sessionID: session.id,
            surface: "test.concurrent",
            timeCreated: 5_000,
            text: "Identical replay",
          })
          const replay = ProjectMemory.captureOccurrenceInTransaction(db, {
            occurrenceKind: "interaction_reply",
            occurrenceID: "concurrent-identical",
            projectID: Instance.project.id,
            sessionID: session.id,
            surface: "test.concurrent",
            timeCreated: 5_000,
            text: "Identical replay",
          })
          expect(replay).toEqual(concurrent)
          expect(ProjectMemory.readInTransaction(db, Instance.project.id).pendingCount).toBe(3)
        })

        await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
        organizerConfigSpy.mockRestore()
        const beforeCommit = ProjectMemory.read(Instance.project.id)
        const covered = ProjectMemory.pending(Instance.project.id).map((entry) => entry.occurrenceID)
        const commitLease = Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "successful-organizer-lease",
            expectedRevision: beforeCommit.revision,
            timeUpdated: 5_999,
          }),
        )
        expect(commitLease).toMatchObject({ id: "successful-organizer-lease", revision: beforeCommit.revision })
        const committed = Database.transaction((db) =>
          ProjectMemory.commitOrganizationInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "successful-organizer-lease",
            baseRevision: beforeCommit.revision,
            coveredOccurrenceIDs: covered,
            markdown:
              "# Project context\n\nThe user needs the initial request and the later identical interaction handled; secrets stay redacted.",
            timeUpdated: 6_000,
          }),
        )
        expect(committed).toMatchObject({ revision: 1, coveredOccurrenceIDs: covered })
        const replayed = Database.transaction((db) =>
          ProjectMemory.commitOrganizationInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "successful-organizer-lease",
            baseRevision: beforeCommit.revision,
            coveredOccurrenceIDs: covered,
            markdown:
              "# Project context\n\nThe user needs the initial request and the later identical interaction handled; secrets stay redacted.",
            timeUpdated: 7_000,
          }),
        )
        expect(replayed).toEqual(committed)
        expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
          filename: "MEMORY.MD",
          scope: "project",
          revision: 1,
          pendingCount: 0,
        })
        expect(ProjectMemory.read(Instance.project.id).content).toContain("The user needs the initial request")
        const page = await tool.execute({ action: "project_read", offset: 19, limit: 8 }, context)
        expect(JSON.parse(page.output).document).toMatchObject({
          content: "The user",
          offset: 19,
          nextOffset: 27,
          revision: 1,
          totalCharacters: ProjectMemory.read(Instance.project.id).content.length,
        })

        Database.close()
        Database.Client()
        expect(ProjectMemory.read(Instance.project.id).content).toContain("initial request")
      },
    })
  })

  test("keeps general Memory outside the Project Memory identity epoch", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const generalID = `mem_general_${"c".repeat(64)}`
        Database.use((db) =>
          db.insert(MemoryFileTable)
            .values({
              id: generalID,
              project_id: Instance.project.id,
              title: "General memory",
              source: "agent",
              kind: "note",
              importance: 60,
              confidence: 75,
            })
            .run(),
        )
        await Database.awaitEffectIdle(30_000)
        Database.close()
        Database.Client()
        const projectID = Instance.project.id
        expect(ProjectMemory.read(projectID)).toMatchObject({ revision: 0, content: "", pendingCount: 0, status: "idle" })
        const files = Database.use(db => db.select({ id: MemoryFileTable.id, kind: MemoryFileTable.kind })
          .from(MemoryFileTable).where(eq(MemoryFileTable.project_id, projectID)).all())
        expect(files).toEqual(expect.arrayContaining([
          { id: generalID, kind: "note" },
          { id: ProjectMemory.TestHooks.documentFile(projectID), kind: "project_context" },
        ]))
      },
    })
  }, 60_000)

  test("rejects compact pending-input and document identity occupancy with typed invariants", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Collision owner" })
        const occurrenceID = "project-memory-collision"
        const pendingFileID = ProjectMemory.TestHooks.userFile(Instance.project.id, "interaction_reply", occurrenceID)
        const documentFileID = ProjectMemory.TestHooks.documentFile(Instance.project.id)
        const documentChunkID = ProjectMemory.TestHooks.documentChunk(Instance.project.id)
        const foreignFileID = Identifier.ascending("memory")
        Database.use((db) => {
          db.insert(MemoryFileTable)
            .values({
              id: pendingFileID,
              project_id: Instance.project.id,
              title: "Foreign memory",
              source: "agent",
              kind: "fact",
              key: "foreign-memory",
              importance: 75,
              confidence: 75,
            })
            .run()
          db.insert(MemoryFileTable)
            .values({
              id: documentFileID,
              project_id: Instance.project.id,
              title: "Project MEMORY.MD",
              source: "reflection",
              kind: "project_context",
              key: "project-memory-document",
              importance: 100,
              confidence: 100,
            })
            .run()
          db.insert(MemoryFileTable)
            .values({
              id: foreignFileID,
              project_id: Instance.project.id,
              title: "Foreign chunk owner",
              source: "agent",
              kind: "fact",
              importance: 75,
              confidence: 75,
            })
            .run()
          db.insert(MemoryChunkTable)
            .values({
              id: documentChunkID,
              file_id: foreignFileID,
              project_id: Instance.project.id,
              content: "{}",
              token_count: 1,
            })
            .run()
        })

        expect(() =>
          Database.transaction((db) =>
            ProjectMemory.captureOccurrenceInTransaction(db, {
              occurrenceKind: "interaction_reply",
              occurrenceID,
              projectID: Instance.project.id,
              sessionID: session.id,
              surface: "test.collision",
              timeCreated: Date.now(),
              text: "Collision must fail closed",
            }),
          ),
        ).toThrow(ProjectMemoryInvariantError)
        expect(() => ProjectMemory.read(Instance.project.id)).toThrow(ProjectMemoryInvariantError)
      },
    })
  })

  test("fences competing Organizer runtimes until lease expiry and rejects the stale result", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Concurrent memory organization" })
        await Session.persistMessage(
          userMessage(
            session.id,
            "Preserve this project decision semantically.",
            8_000,
            ProjectMemory.userInputExtra({
              surface: "test.concurrent-organizer",
              literalText: "Preserve this project decision semantically.",
            }),
          ),
        )
        const snapshot = ProjectMemory.read(Instance.project.id)
        const coveredOccurrenceIDs = ProjectMemory.pending(Instance.project.id).map((entry) => entry.occurrenceID)
        const availableLease = Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "available-stream",
            expectedRevision: snapshot.revision,
            leaseTtlMs: 100,
            timeUpdated: 1_000,
          }),
        )
        expect(availableLease).toMatchObject({ id: "available-stream", expiresAt: 1_100 })

        Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "missing-model-competitor",
            expectedRevision: snapshot.revision,
            timeUpdated: 1_050,
          }),
        )
        const competingFifo = Database.transaction((db) =>
          ProjectMemory.markUnavailableAndTrimInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "missing-model-competitor",
            generation: "must-not-apply",
            expectedRevision: snapshot.revision,
            expectedOccurrenceIDs: coveredOccurrenceIDs,
            pendingAvailabilityLimit: 0,
            allowTrim: true,
            message: "The competing runtime has no model.",
          }),
        )
        expect(competingFifo).toEqual({ applied: false, droppedOccurrenceIDs: [] })
        expect(ProjectMemory.read(Instance.project.id).pendingCount).toBe(1)

        expect(
          Database.transaction((db) =>
            ProjectMemory.setStatusInTransaction(db, {
              projectID: Instance.project.id,
              leaseID: "available-stream",
              status: "capacity_reached",
              generation: "expired-status",
              expectedRevision: snapshot.revision,
              message: "An expired Organizer must not settle status.",
              timeUpdated: 1_101,
            }),
          ),
        ).toBe(false)
        expect(
          Database.transaction((db) =>
            ProjectMemory.markUnavailableAndTrimInTransaction(db, {
              projectID: Instance.project.id,
              leaseID: "available-stream",
              generation: "expired-fifo",
              expectedRevision: snapshot.revision,
              expectedOccurrenceIDs: coveredOccurrenceIDs,
              pendingAvailabilityLimit: 0,
              allowTrim: true,
              message: "An expired Organizer must not delete pending input.",
              timeUpdated: 1_101,
            }),
          ),
        ).toEqual({ applied: false, droppedOccurrenceIDs: [] })
        expect(() =>
          Database.transaction((db) =>
            ProjectMemory.commitOrganizationInTransaction(db, {
              projectID: Instance.project.id,
              leaseID: "available-stream",
              baseRevision: snapshot.revision,
              coveredOccurrenceIDs,
              markdown: "# Project context\n\nExpired organizer output.",
              timeUpdated: 1_101,
            }),
          ),
        ).toThrow(ProjectMemoryInvariantError)
        expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
          pendingCount: 1,
          status: "organizing",
          notice: undefined,
        })

        const takeoverLease = Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "expired-lease-takeover",
            expectedRevision: snapshot.revision,
            timeUpdated: 1_101,
          }),
        )
        expect(takeoverLease).toMatchObject({ id: "expired-lease-takeover", revision: snapshot.revision })
        expect(() =>
          Database.transaction((db) =>
            ProjectMemory.commitOrganizationInTransaction(db, {
              projectID: Instance.project.id,
              leaseID: "available-stream",
              baseRevision: snapshot.revision,
              coveredOccurrenceIDs,
              markdown: "# Project context\n\nStale organizer output.",
              timeUpdated: 1_102,
            }),
          ),
        ).toThrow(ProjectMemoryInvariantError)
        expect(ProjectMemory.read(Instance.project.id).pendingCount).toBe(1)

        const committed = Database.transaction((db) =>
          ProjectMemory.commitOrganizationInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "expired-lease-takeover",
            baseRevision: snapshot.revision,
            coveredOccurrenceIDs,
            markdown: "# Project context\n\nThe project requires the decision to be preserved semantically.",
            timeUpdated: 1_102,
          }),
        )
        expect(committed).toMatchObject({ revision: snapshot.revision + 1, coveredOccurrenceIDs })
        expect(ProjectMemory.read(Instance.project.id)).toMatchObject({ pendingCount: 0, status: "idle" })
      },
    })
  })

  test("revokes an active Organizer lease when model availability changes", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Memory model configuration race" })
        await Session.persistMessage(
          userMessage(
            session.id,
            "Use the newly configured memory model.",
            9_000,
            ProjectMemory.userInputExtra({
              surface: "test.config-race",
              literalText: "Use the newly configured memory model.",
            }),
          ),
        )
        const snapshot = ProjectMemory.read(Instance.project.id)
        const coveredOccurrenceIDs = ProjectMemory.pending(Instance.project.id).map((entry) => entry.occurrenceID)
        Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "pre-config-change",
            expectedRevision: snapshot.revision,
          }),
        )
        const generation = Database.transaction((db) =>
          ProjectMemory.invalidateOrganizerAvailabilityInTransaction(db, { projectID: Instance.project.id }),
        )
        expect(generation).toBe(1)
        expect(() =>
          Database.transaction((db) =>
            ProjectMemory.commitOrganizationInTransaction(db, {
              projectID: Instance.project.id,
              leaseID: "pre-config-change",
              baseRevision: snapshot.revision,
              coveredOccurrenceIDs,
              markdown: "# Project context\n\nOutput from the old model configuration.",
            }),
          ),
        ).toThrow(ProjectMemoryInvariantError)
        const staleFifo = Database.transaction((db) =>
          ProjectMemory.markUnavailableAndTrimInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "pre-config-change",
            generation: "stale-config-fifo",
            expectedRevision: snapshot.revision,
            expectedOccurrenceIDs: coveredOccurrenceIDs,
            pendingAvailabilityLimit: 0,
            allowTrim: true,
            message: "Old configuration must not delete pending input.",
          }),
        )
        expect(staleFifo).toEqual({ applied: false, droppedOccurrenceIDs: [] })
        expect(ProjectMemory.read(Instance.project.id).pendingCount).toBe(1)
        const replacement = Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "post-config-change",
            expectedRevision: snapshot.revision,
          }),
        )
        expect(replacement).toMatchObject({ id: "post-config-change", availabilityGeneration: 1 })
      },
    })
  })

  test("routes global project config invalidation to each Organizer registration identity", async () => {
    await using projectA = await memoryProject()
    await using projectB = await memoryProject()
    let projectAID = ""
    let projectBID = ""
    let projectAConfig!: Config.Info
    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        projectAID = Instance.project.id
        projectAConfig = await Config.get()
        ProjectMemoryOrganizer.init()
      },
    })
    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        projectBID = Instance.project.id
        ProjectMemoryOrganizer.init()
        await GlobalBus.emitAndWait("event", {
          directory: projectA.path,
          payload: { type: Config.Event.ProjectChanged.type, properties: projectAConfig },
        })
      },
    })

    const projectALease = Database.transaction((db) =>
      ProjectMemory.beginOrganizerAttemptInTransaction(db, {
        projectID: projectAID,
        leaseID: "project-a-after-config",
        expectedRevision: 0,
      }),
    )
    const projectBLease = Database.transaction((db) =>
      ProjectMemory.beginOrganizerAttemptInTransaction(db, {
        projectID: projectBID,
        leaseID: "project-b-unchanged",
        expectedRevision: 0,
      }),
    )
    expect(projectALease).toMatchObject({ availabilityGeneration: 1 })
    expect(projectBLease).toMatchObject({ availabilityGeneration: 0 })
  })

  test("reinitializes one Organizer subscription set after its initial request transaction fails", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const requestSpy = spyOn(ProjectMemory, "requestOrganizationInTransaction").mockImplementationOnce(() => {
          throw new Error("injected initial Project Memory request failure")
        })
        try {
          expect(() => ProjectMemoryOrganizer.init()).toThrow("injected initial Project Memory request failure")
        } finally {
          requestSpy.mockRestore()
        }

        ProjectMemoryOrganizer.init()
        await GlobalBus.emitAndWait("event", {
          directory: project.path,
          payload: { type: Config.Event.ProjectChanged.type, properties: await Config.get() },
        })
        const lease = Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID,
            leaseID: "reinitialized-organizer",
            expectedRevision: 0,
          }),
        )
        expect(lease).toMatchObject({ availabilityGeneration: 1 })
      },
    })
  })

  test("reports a committed runtime projection failure and advances the Organizer barrier on retry", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        ProjectMemoryOrganizer.init()
        const originalLease = Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID,
            leaseID: "pre-config-projection-failure",
            expectedRevision: 0,
          }),
        )
        expect(originalLease).toMatchObject({ availabilityGeneration: 0 })

        const { MCP } = await import("../../src/mcp")
        const mcpSpy = spyOn(MCP, "prepareProjectConfigReconciliation")
          .mockResolvedValueOnce(async () => {
            throw new Error("injected MCP config reconciliation failure")
          })
          .mockResolvedValue(async () => undefined)
        try {
          let committedError: Config.ProjectConfigCommittedReconcileError | undefined
          try {
            await Config.updateProjectPatch({ permission_mode: "ask" })
          } catch (error) {
            expect(error).toBeInstanceOf(Config.ProjectConfigCommittedReconcileError)
            committedError = error as Config.ProjectConfigCommittedReconcileError
          }
          await waitFor(
            () => mcpSpy.mock.calls.length >= 2,
            "Committed runtime projection failure did not receive its queued peer retry",
          )
          expect(committedError?.committed).toBe(true)
          expect(committedError?.config).toMatchObject({ permission_mode: "ask" })
          expect(committedError?.errors).toHaveLength(1)
          expect(committedError?.errors[0]).toEqual(
            expect.objectContaining({ message: "injected MCP config reconciliation failure" }),
          )

          await waitFor(
            () => ProjectMemory.read(projectID).status === "retry_wait",
            "Queued peer retry did not publish the committed config change to Project Memory",
          )
          const replacementLease = Database.transaction((db) =>
            ProjectMemory.beginOrganizerAttemptInTransaction(db, {
              projectID,
              leaseID: "post-config-projection-retry",
              expectedRevision: 0,
            }),
          )
          expect(replacementLease).toMatchObject({ availabilityGeneration: 1 })
        } finally {
          mcpSpy.mockRestore()
        }
      },
    })
  })

  test("applies pending FIFO only when the same unavailable generation owns a persisted Organizer lease twice", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Unavailable memory agent" })
        for (let index = 0; index < 3; index += 1) {
          const message = userMessage(
            session.id,
            `Pending intent ${index + 1}`,
            10_000 + index,
            ProjectMemory.userInputExtra({ surface: "test.unavailable", literalText: `Pending intent ${index + 1}` }),
          )
          await Session.persistMessage(message)
        }
        const before = ProjectMemory.read(Instance.project.id)
        const occurrenceIDs = ProjectMemory.pending(Instance.project.id).map((entry) => entry.occurrenceID)
        const firstLease = Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "first-unavailable-lease",
            expectedRevision: before.revision,
          }),
        )
        expect(firstLease).toMatchObject({ id: "first-unavailable-lease", availabilityGeneration: 0 })
        const first = Database.transaction((db) =>
          ProjectMemory.markUnavailableAndTrimInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "first-unavailable-lease",
            generation: "unavailable-generation",
            expectedRevision: before.revision,
            expectedOccurrenceIDs: occurrenceIDs,
            pendingAvailabilityLimit: 2,
            allowTrim: false,
            message: "Memory Organizer has no configured model.",
          }),
        )
        expect(first).toEqual({ applied: true, droppedOccurrenceIDs: [] })
        const secondLease = Database.transaction((db) =>
          ProjectMemory.beginOrganizerAttemptInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "second-unavailable-lease",
            expectedRevision: before.revision,
          }),
        )
        expect(secondLease).toMatchObject({ id: "second-unavailable-lease", availabilityGeneration: 0 })
        const applied = Database.transaction((db) =>
          ProjectMemory.markUnavailableAndTrimInTransaction(db, {
            projectID: Instance.project.id,
            leaseID: "second-unavailable-lease",
            generation: "unavailable-generation",
            expectedRevision: before.revision,
            expectedOccurrenceIDs: occurrenceIDs,
            pendingAvailabilityLimit: 2,
            allowTrim: true,
            message: "Memory Organizer has no configured model.",
          }),
        )
        expect(applied).toEqual({ applied: true, droppedOccurrenceIDs: [occurrenceIDs[0]!] })
        expect(ProjectMemory.pending(Instance.project.id).map((entry) => entry.text)).toEqual([
          "Pending intent 2",
          "Pending intent 3",
        ])
        expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
          filename: "MEMORY.MD",
          scope: "project",
          status: "unavailable",
          pendingCount: 2,
          droppedPendingCount: 1,
          notice: { generation: "unavailable-generation", acknowledged: false },
        })
      },
    })
  })

  test("project organization uses the helper protocol while its billing session owns an execution goal", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Owner with a goal" })
        const owner = resolveGoalOwner({ kind: "chat", id: session.id })
        const goal = createContinuousGoal(owner, { requestID: "archive-brief", objective: "Finish the archive" }, "user")
        const helper = await HelperAgentRegistry.get("memory")
        const assembled = await assembleRequestSystemPrompt({
          agentID: helper.name,
          agent: sessionRuntimeFromNativeAgent(helper),
          sessionID: session.id,
          model: organizerModel(),
          system: [],
        })
        expect({ owner: goal.owner, assembled }).toEqual({
          owner: { kind: "chat", id: session.id },
          assembled: [[helper.prompt, helper.promptAppend, SystemPrompt.requestLanguage()].filter(Boolean).join("\n\n")],
        })
        expect(assembled[0]).toContain("Preserve explicit handoffs, requested deliverables and their precise sources")
        expect(assembled[0]).toContain("Keep one-off operations and transient execution details in their original Session.")
      },
    })
  })

  test("manual organize route uses the pending FIFO owner's canonical Session model", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const automaticDrain = Bus.TestHooks.suppressAutomaticDurableDrain()
        const { root: session } = await taskFixture(
          "Manual Organizer model authority",
          "user",
          undefined,
          { model: `${model.providerID}/${model.modelID}` },
        )
        await Session.persistMessage(
          userMessage(
            session.id,
            "Keep the Memory Organizer on the pending owner's configured model.",
            19_000,
            ProjectMemory.userInputExtra({
              surface: "test.organizer.manual-route",
              literalText: "Keep the Memory Organizer on the pending owner's configured model.",
            }),
          ),
        )
        const pending = ProjectMemory.pending(Instance.project.id)
        const candidate = JSON.stringify({
          baseRevision: 0,
          coveredOccurrenceIDs: pending.map((entry) => entry.occurrenceID),
          disposition: "organized",
          markdown: "# Project context\n\nThe pending owner's canonical model organizes Project MEMORY.MD.",
        })
        const resolvedModel = organizerModel()
        const modelRequests: Array<{ providerID: string; modelID: string }> = []
        const modelSpy = spyOn(Provider, "getModel").mockImplementation(async (providerID, modelID) => {
          modelRequests.push({ providerID, modelID })
          return resolvedModel
        })
        const streamCalls: Parameters<typeof LLM.stream>[0][] = []
        const streamSpy = mockPreparedStream(async (input) => {
          streamCalls.push(input)
          if (streamCalls.length === 1) throw new APICallError({ message: "local fixture service unavailable", url: "https://example.invalid/responses", requestBodyValues: {}, statusCode: 503, isRetryable: true })
          return textOnlyLLMStream(candidate)
        })
        try {
          const response = await Server.App().request("/experimental/project-memory/organize", {
            method: "POST",
            headers: { "x-opencorvus-directory": project.path },
          })
          expect(response.status).toBe(200)
          const body = (await response.json()) as {
            result: { status: string; revision: number }
            document: { status: string; revision: number; pendingCount: number; content: string }
          }
          expect(body).toMatchObject({
            result: { status: "idle", revision: 1 },
            document: { status: "idle", revision: 1, pendingCount: 0 },
          })
          expect(body.document.content).toContain("pending owner's canonical model")
          expect(modelRequests).toContainEqual(model)
          expect(streamCalls.map((call) => call.activity?.attempt)).toEqual([0, 1])
          expect(new Set(streamCalls.map((call) => call.activity?.id)).size).toBe(1)
          expect(streamCalls[0]?.activity?.id).toEqual(expect.any(String))
          for (const call of streamCalls) {
            expect(call).toMatchObject({
              agentID: "memory",
              sessionID: session.id,
              requestID: pending[0]!.occurrenceID,
              model: { providerID: model.providerID, id: model.modelID },
              config: { model: `${model.providerID}/${model.modelID}` },
            })
          }
          automaticDrain[Symbol.dispose]()
          Bus.resumeDurablePublications()
          await waitFor(
            () => Bus.TestHooks.outbox().length === 0,
            "Manual Organizer publication receipt did not settle",
          )
        } finally {
          automaticDrain[Symbol.dispose]()
          streamSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  })

  test("the first admitted Task owns the model even when another Task reports an earlier source time", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const firstModel = { providerID: "test", modelID: "fifo-first" }
        const secondModel = { providerID: "test", modelID: "fifo-second" }
        const first = await taskFixture("First FIFO owner", "mission", undefined, {
          model: `${firstModel.providerID}/${firstModel.modelID}`,
        })
        const second = await taskFixture("Second FIFO owner", "mission", undefined, {
          model: `${secondModel.providerID}/${secondModel.modelID}`,
        })
        const modelRequests: Array<{ providerID: string; modelID: string }> = []
        const modelSpy = spyOn(Provider, "getModel").mockImplementation(async (providerID, modelID) => {
          modelRequests.push({ providerID, modelID })
          return { ...organizerModel(), providerID, id: modelID }
        })
        const streamCalls: Parameters<typeof LLM.stream>[0][] = []
        const streamSpy = mockPreparedStream(async (input) => {
          streamCalls.push(input)
          const candidate = JSON.stringify({
            baseRevision: ProjectMemory.read(Instance.project.id).revision,
            coveredOccurrenceIDs: ProjectMemory.pending(Instance.project.id).map((entry) => entry.occurrenceID),
            disposition: "organized",
            markdown: "# Project context\n\nThe oldest pending Task owns the cross-Task Organizer model.",
          })
          return textOnlyLLMStream(candidate)
        })
        try {
          Database.transaction((db) => {
            ProjectMemory.captureOccurrenceInTransaction(db, {
              occurrenceKind: "interaction_reply",
              occurrenceID: "fifo-owner-first",
              projectID: Instance.project.id,
              taskID: first.taskID,
              sessionID: first.root.id,
              surface: "test.organizer.fifo-owner",
              timeCreated: 19_300,
              text: "First Task owns this Organizer batch.",
            })
            ProjectMemory.captureOccurrenceInTransaction(db, {
              occurrenceKind: "interaction_reply",
              occurrenceID: "fifo-owner-second",
              projectID: Instance.project.id,
              taskID: second.taskID,
              sessionID: second.root.id,
              surface: "test.organizer.fifo-owner",
              timeCreated: 19_299,
              text: "Second Task follows in the same Organizer batch.",
            })
          })
          const result = await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
          expect(result).toMatchObject({ status: "idle", revision: 1 })
          expect(modelRequests).toEqual([firstModel])
          expect(streamCalls).toHaveLength(1)
          expect(streamCalls[0]).toMatchObject({
            sessionID: first.root.id,
            requestID: "fifo-owner-first",
            model: { providerID: firstModel.providerID, id: firstModel.modelID },
            config: { model: `${firstModel.providerID}/${firstModel.modelID}` },
          })
          expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
            status: "idle",
            revision: 1,
            pendingCount: 0,
          })
        } finally {
          streamSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  }, 15_000)

  test("advances unavailable FIFO proof one owner at a time before organizing the next configured Task", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const first = await taskFixture("First unavailable FIFO owner", "mission")
        const second = await taskFixture("Second unavailable FIFO owner", "mission")
        const configured = await taskFixture("Configured FIFO successor", "mission")
        const configuredSnapshot = {
          model: `${model.providerID}/${model.modelID}`,
          experimental: { memory: { pending_availability_limit: 10 } },
        } as Config.Info
        const unavailableSnapshot = {
          experimental: { memory: { pending_availability_limit: 10 } },
        } as Config.Info
        const configSpy = spyOn(EffectiveConfig, "effective").mockImplementation(async (scope) =>
          scope?.taskID === configured.taskID ? configuredSnapshot : unavailableSnapshot,
        )
        const modelRequests: Array<{ providerID: string; modelID: string }> = []
        const modelSpy = spyOn(Provider, "getModel").mockImplementation(async (providerID, modelID) => {
          modelRequests.push({ providerID, modelID })
          return organizerModel()
        })
        const streamCalls: Parameters<typeof LLM.stream>[0][] = []
        const streamSpy = mockPreparedStream(async (input) => {
          streamCalls.push(input)
          const candidate = JSON.stringify({
            baseRevision: 0,
            coveredOccurrenceIDs: ProjectMemory.pending(Instance.project.id).map((entry) => entry.occurrenceID),
            disposition: "organized",
            markdown: "# Project context\n\nThe configured FIFO successor organized after unavailable heads settled.",
          })
          return textOnlyLLMStream(candidate)
        })
        try {
          Database.transaction((db) => {
            const owners = [first, second, ...Array.from({ length: 10 }, () => configured)]
            for (const [index, task] of owners.entries()) {
              ProjectMemory.captureOccurrenceInTransaction(db, {
                occurrenceKind: "interaction_reply",
                occurrenceID: `owner-scoped-unavailable-${index + 1}`,
                projectID: Instance.project.id,
                taskID: task.taskID,
                sessionID: task.root.id,
                surface: "test.organizer.owner-scoped-unavailable",
                timeCreated: 19_400 + index,
                text: `Owner-scoped pending input ${index + 1}`,
              })
            }
          })

          const firstAttempt = await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
          expect(firstAttempt).toMatchObject({ status: "unavailable", droppedOccurrenceIDs: [] })
          const firstSettlement = await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
          expect(firstSettlement).toMatchObject({
            status: "unavailable",
            droppedOccurrenceIDs: ["owner-scoped-unavailable-1"],
          })

          const secondAttempt = await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
          expect(secondAttempt).toMatchObject({ status: "unavailable", droppedOccurrenceIDs: [] })
          expect(ProjectMemory.read(Instance.project.id)).toMatchObject({ pendingCount: 11, droppedPendingCount: 1 })
          const secondSettlement = await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
          expect(secondSettlement).toMatchObject({
            status: "unavailable",
            droppedOccurrenceIDs: ["owner-scoped-unavailable-2"],
          })

          const organized = await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
          expect(organized).toMatchObject({ status: "idle", revision: 1 })
          expect(modelRequests).toEqual([model])
          expect(streamCalls).toHaveLength(1)
          expect(streamCalls[0]).toMatchObject({
            sessionID: configured.root.id,
            config: configuredSnapshot,
          })
          expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
            status: "idle",
            revision: 1,
            pendingCount: 0,
            droppedPendingCount: 2,
          })
        } finally {
          streamSpy.mockRestore()
          modelSpy.mockRestore()
          configSpy.mockRestore()
        }
      },
    })
  }, 15_000)

  test("settles a pending Task without a bound root Session as durable unavailable", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await taskFixture("Missing Organizer owner", "mission", undefined, { model: null })
        await Session.persistMessage(
          userMessage(
            task.root.id,
            "Keep this pending input until its owning Task has a canonical model scope.",
            19_100,
            ProjectMemory.userInputExtra({
              surface: "test.organizer.missing-owner",
              literalText: "Keep this pending input until its owning Task has a canonical model scope.",
            }),
          ),
        )
        await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
        Database.transaction((db) => {
          db.update(EngineTaskTable).set({ session_id: null }).where(eq(EngineTaskTable.id, task.taskID)).run()
          ProjectMemory.invalidateOrganizerAvailabilityInTransaction(db, { projectID: Instance.project.id })
        })

        const result = await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })

        expect(result).toMatchObject({ status: "unavailable", revision: 0, applied: true })
        expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
          status: "unavailable",
          revision: 0,
          pendingCount: 1,
          notice: {
            acknowledged: false,
            message: `Project MEMORY.MD pending Task ${task.taskID} has no bound root Session model configuration.`,
          },
        })
      },
    })
  })

  test("revokes an Organizer attempt whose single effective configuration snapshot becomes stale", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const task = await taskFixture("Organizer configuration snapshot", "mission", undefined, { model: null })
        await Session.persistMessage(
          userMessage(
            task.root.id,
            "Organize this input from one coherent configuration generation.",
            19_200,
            ProjectMemory.userInputExtra({
              surface: "test.organizer.config-snapshot",
              literalText: "Organize this input from one coherent configuration generation.",
            }),
          ),
        )
        await ProjectMemoryOrganizer.run({ projectID: Instance.project.id })
        Database.use((db) =>
          db
            .update(SessionTable)
            .set({ metadata: { configOverlay: { model: `${model.providerID}/${model.modelID}` } } })
            .where(eq(SessionTable.id, task.root.id))
            .run(),
        )
        const configSnapshot = {
          model: `${model.providerID}/${model.modelID}`,
          experimental: {
            memory: {
              enabled: true,
              document_token_limit: 10_000,
              organizer_input_token_budget: 32_000,
              pending_availability_limit: 500,
            },
          },
        } as Config.Info
        let effectiveReads = 0
        const configSpy = spyOn(EffectiveConfig, "effective").mockImplementation(async () => {
          effectiveReads += 1
          if (effectiveReads === 1) {
            Database.transaction((db) =>
              ProjectMemory.invalidateOrganizerAvailabilityInTransaction(db, { projectID: Instance.project.id }),
            )
          }
          return effectiveReads === 1 ? configSnapshot : { ...configSnapshot }
        })
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(organizerModel())
        const streamCalls: Parameters<typeof LLM.stream>[0][] = []
        const streamSpy = mockPreparedStream(async (input) => {
          streamCalls.push(input)
          const candidate = JSON.stringify({
            baseRevision: 0,
            coveredOccurrenceIDs: ProjectMemory.pending(Instance.project.id).map((entry) => entry.occurrenceID),
            disposition: "organized",
            markdown: "# Project context\n\nOne coherent Organizer configuration snapshot.",
          })
          return textOnlyLLMStream(candidate)
        })
        try {
          await expect(ProjectMemoryOrganizer.run({ projectID: Instance.project.id })).rejects.toBeInstanceOf(
            ProjectMemoryInvariantError,
          )
          // The attempt uses its original model configuration. Policy is rechecked before streaming and publication.
          expect(effectiveReads).toBe(3)
          expect(streamCalls).toHaveLength(1)
          expect(streamCalls[0]!.config).toBe(configSnapshot)
          const replacement = Database.transaction((db) =>
            ProjectMemory.beginOrganizerAttemptInTransaction(db, {
              projectID: Instance.project.id,
              leaseID: "coherent-config-replacement",
              expectedRevision: 0,
            }),
          )
          expect(replacement).toMatchObject({ id: "coherent-config-replacement", availabilityGeneration: 1 })
        } finally {
          streamSpy.mockRestore()
          modelSpy.mockRestore()
          configSpy.mockRestore()
        }
      },
    })
  })

  test("an unchanged first batch settles empty and a later commitment creates the first document", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        using drain = Bus.TestHooks.suppressAutomaticDurableDrain()
        const session = await Session.create({ kind: "assistant", title: "Measurements" })
        const projectID = Instance.project.id
        const capture = async (text: string) => {
          const message = userMessage(session.id, text, Date.now(),
            ProjectMemory.userInputExtra({ surface: "test.organizer", literalText: text }))
          await Session.persistMessage(message)
          return message.info.id
        }
        const config = { model: `${model.providerID}/${model.modelID}` }
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(organizerModel())
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(config as never)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(config as never)
        let candidate = ""
        const streamSpy = mockPreparedStream(async () => textOnlyLLMStream(candidate))
        try {
          const first = await capture("Convert 42 metres to centimetres.")
          candidate = JSON.stringify({ baseRevision: 0, coveredOccurrenceIDs: [first], disposition: "unchanged" })
          expect(await ProjectMemoryOrganizer.run()).toMatchObject({
            status: "idle", revision: 1, coveredOccurrenceIDs: [first], tokenCount: 0,
          })
          Database.close()
          expect(ProjectMemory.read(projectID)).toMatchObject({
            revision: 1, content: "", tokenCount: 0, pendingCount: 0, status: "idle",
          })
          const next = await capture("Use metres for all warehouse dimensions in this Project.")
          const markdown = "# Warehouse\n\nRecord dimensions in metres."
          candidate = JSON.stringify({ baseRevision: 1, coveredOccurrenceIDs: [next], disposition: "organized", markdown })
          expect(await ProjectMemoryOrganizer.run()).toMatchObject({
            status: "idle", revision: 2, coveredOccurrenceIDs: [next],
          })
          expect(ProjectMemory.read(projectID)).toMatchObject({
            revision: 2, content: markdown + "\n", pendingCount: 0, status: "idle",
          })
        } finally {
          streamSpy.mockRestore()
          baseSpy.mockRestore()
          configSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  })

  test("consumes the abortable memory-agent text stream and commits its semantic replacement envelope", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const automaticDrain = Bus.TestHooks.suppressAutomaticDurableDrain()
        const session = await Session.create({ kind: "assistant", title: "Organizer semantic consolidation" })
        for (const [index, text] of [
          "Keep every raw quote forever.",
          "Correction: maintain the complete meaning, not a quotation ledger, and cap the project context at 10k tokens.",
        ].entries()) {
          await Session.persistMessage(
            userMessage(
              session.id,
              text,
              20_000 + index,
              ProjectMemory.userInputExtra({ surface: "test.organizer", literalText: text }),
            ),
          )
        }
        const pending = ProjectMemory.pending(Instance.project.id)
        let candidate = JSON.stringify({
          baseRevision: 0,
          coveredOccurrenceIDs: pending.map((entry) => entry.occurrenceID),
          disposition: "organized",
          markdown:
            "# Project context\n\nThe dedicated Memory Organizer maintains complete intended meaning rather than a quotation ledger. Project context is capped at 10,000 estimated tokens.",
        })
        const resolvedModel = organizerModel()
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(resolvedModel)
        const streamCalls: Parameters<typeof LLM.stream>[0][] = []
        const streamSpy = mockPreparedStream(async (input) => {
          streamCalls.push(input)
          const split = Math.floor(candidate.length / 2)
          return textOnlyLLMStream(candidate.slice(0, split), candidate.slice(split))
        })
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue({
          model: `${model.providerID}/${model.modelID}`,
          experimental: {
            memory: {
              enabled: true,
              document_token_limit: 10_000,
              organizer_input_token_budget: 32_000,
              pending_availability_limit: 500,
            },
          },
        } as never)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue({
          model: `${model.providerID}/${model.modelID}`,
        } as never)
        try {
          const result = await ProjectMemoryOrganizer.run({
            projectID: Instance.project.id,
          })
          expect(result).toMatchObject({ status: "idle", revision: 1 })
          expect(streamCalls).toHaveLength(1)
          expect(streamCalls[0]).toMatchObject({ agentID: "memory", tools: {}, abort: expect.any(AbortSignal), toolChoice: "none" })
          expect(LLM.streamRequestIdentity(streamCalls[0]!).requestID).toBe(pending[0]!.occurrenceID)
          const messages = streamCalls[0]!.messages
          expect(messages.map((message) => message.role)).toEqual(["user", "user"])
          expect(messages[0]!.content).toContain("CURRENT PROJECT MEMORY.MD\n\n(empty)")
          const submitted = String(messages[1]!.content)
          expect(submitted).toContain("baseRevision must be 0.")
          const captures = JSON.parse(submitted.split("\n\nORDERED USER INPUTS AT CAPTURE\n\n").at(-1)!)
          expect(captures).toEqual(pending)
          expect(captures[1].context).toMatchObject([{ messageID: pending[0]!.occurrenceID, text: pending[0]!.text }])
          expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
            filename: "MEMORY.MD",
            scope: "project",
            status: "idle",
            revision: 1,
            pendingCount: 0,
          })
          expect(ProjectMemory.read(Instance.project.id).content).toContain("complete intended meaning")
          const original = ProjectMemory.read(Instance.project.id)
          for (const [index, text] of ["Repeat the limit.", "What was the limit again?"].entries()) {
            await Session.persistMessage(userMessage(
              session.id, text, 20_002 + index,
              ProjectMemory.userInputExtra({ surface: "test.organizer", literalText: text }),
            ))
          }
          const covered = ProjectMemory.pending(Instance.project.id).map(entry => entry.occurrenceID)
          expect(covered).toHaveLength(2)
          candidate = JSON.stringify({ baseRevision: 1, disposition: "unchanged", coveredOccurrenceIDs: covered.slice(0, 1) })
          await expect(ProjectMemoryOrganizer.run()).rejects.toThrow("exact revision and selected inputs")
          expect(ProjectMemory.read(Instance.project.id)).toMatchObject({ revision: 1, pendingCount: 2, status: "retry_wait" })
          candidate = JSON.stringify({ baseRevision: 1, disposition: "unchanged", coveredOccurrenceIDs: covered })
          expect(await ProjectMemoryOrganizer.run()).toMatchObject({
            status: "idle", revision: 2, coveredOccurrenceIDs: covered, tokenCount: original.tokenCount,
          })
          expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
            content: original.content, revision: 2, pendingCount: 0, status: "idle", tokenCount: original.tokenCount,
          })
          const correction = "Correct the limit to 8,500 and retain the label 𠮷野 $&."
          await Session.persistMessage(userMessage(
            session.id, correction, 20_004,
            ProjectMemory.userInputExtra({ surface: "test.organizer", literalText: correction }),
          ))
          const batch = ProjectMemory.pending(Instance.project.id).map((entry) => entry.occurrenceID)
          const previousDocument = streamCalls.at(-1)!.messages[0]
          expect(previousDocument?.content).toContain(original.content.trim())
          const edit = (oldString: string) => JSON.stringify({
            baseRevision: 2,
            coveredOccurrenceIDs: batch,
            disposition: "edited",
            edits: [
              { oldString: "10,000", newString: "8,500" },
              { oldString, newString: "8,500 estimated tokens.\n\nLabel: 𠮷野 $&" },
            ],
          })
          for (const [anchor, reason] of [
            ["Project context", "Found multiple matches"],
            ["absent passage", "Could not find oldString"],
          ] as const) {
            candidate = edit(anchor)
            await expect(ProjectMemoryOrganizer.run()).rejects.toThrow(reason)
            const [document, incoming] = streamCalls.at(-1)!.messages
            expect(document).toEqual(previousDocument)
            expect(incoming!.content).toContain(`coveredOccurrenceIDs must be exactly ${JSON.stringify(batch)}.`)
            expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
              content: original.content, revision: 2, pendingCount: 1, status: "retry_wait",
            })
          }
          candidate = JSON.stringify({
            baseRevision: 2, coveredOccurrenceIDs: batch, disposition: "organized", markdown: "abcd".repeat(10_001),
          })
          expect(await ProjectMemoryOrganizer.run()).toMatchObject({
            status: "capacity_reached", revision: 2, tokenCount: 10_001,
          })
          expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
            content: original.content, tokenCount: original.tokenCount, revision: 2, pendingCount: 1,
            notice: {
              status: "capacity_reached",
              message: `Proposed project memory uses 10001 estimated tokens. The limit is 10000. The saved document still uses ${original.tokenCount}. Organize memory to consolidate older context.`,
            },
          })
          candidate = edit("8,500 estimated tokens.")
          expect(await ProjectMemoryOrganizer.run()).toMatchObject({
            status: "idle", revision: 3, coveredOccurrenceIDs: batch,
          })
          const [retryDocument, retryBatch] = streamCalls.at(-1)!.messages
          expect(retryDocument).toEqual(previousDocument)
          expect(retryDocument!.content).toContain(`Current document uses ${original.tokenCount} of 10000 estimated tokens.`)
          expect(retryBatch!.content).toContain("A previous candidate for this revision exceeded the document limit.")
          expect(retryBatch!.content).toContain(`coveredOccurrenceIDs must be exactly ${JSON.stringify(batch)}.`)
          expect(ProjectMemory.read(Instance.project.id)).toMatchObject({
            content: "# Project context\n\nThe dedicated Memory Organizer maintains complete intended meaning rather than a quotation ledger. Project context is capped at 8,500 estimated tokens.\n\nLabel: 𠮷野 $&\n",
            revision: 3, pendingCount: 0, status: "idle",
          })
          automaticDrain[Symbol.dispose]()
          Bus.resumeDurablePublications()
          await waitFor(() => Bus.TestHooks.outbox().length === 0, "Organizer publication receipt did not settle")
        } finally {
          automaticDrain[Symbol.dispose]()
          baseSpy.mockRestore()
          configSpy.mockRestore()
          streamSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  })

  test("one Organizer request covers a long input and its immediate correction with exact context references", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        using drain = Bus.TestHooks.suppressAutomaticDurableDrain()
        const session = await Session.create({ kind: "assistant", title: "库位复核" })
        const text = "签收按包登记。\n" + "仓库复核".repeat(2450) + "🧭南门交班。"
        const correction = "只改登记单位为箱，地点不变。"
        const literal = "原始说明".repeat(30)
        const expanded = "实际捕获的预处理文本".repeat(14)
        const inputs = [
          [text, text],
          [correction, correction],
          [expanded, literal],
          ["继续沿用。", "继续沿用。"],
        ] as const
        for (const [index, [visible, original]] of inputs.entries()) {
          const message = userMessage(
            session.id,
            visible,
            20000 + index,
            ProjectMemory.userInputExtra({ surface: "test.organizer", literalText: original }),
          )
          const parts: Message.Part[] = [...message.parts]
          if (index === 0) {
            parts.push({
              id: Identifier.ascending("part"),
              messageID: message.info.id,
              sessionID: session.id,
              type: "file",
              mime: "text/csv",
              filename: "库位.csv",
              url: "file:///public/locations.csv",
            })
          }
          await Session.persistMessage({ info: message.info, parts })
        }
        const projectID = Instance.project.id
        const pending = ProjectMemory.pending(projectID)
        const ids = pending.map((entry) => entry.occurrenceID)
        const config = {
          model: `${model.providerID}/${model.modelID}`,
          experimental: { memory: { enabled: true, organizer_input_token_budget: 12_000, document_token_limit: 9000 } },
        }
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(organizerModel())
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(config as never)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(config as never)
        const requests: string[] = []
        const streamSpy = mockPreparedStream(async (input) => {
          requests.push(String(input.messages[1]!.content))
          return textOnlyLLMStream(
            JSON.stringify({
              baseRevision: 0,
              coveredOccurrenceIDs: ids,
              disposition: "organized",
              markdown: "# 南门交班，按箱登记",
            }),
          )
        })
        try {
          expect(pending.map((item) => item.text)).toEqual([text, correction, literal, "继续沿用。"])
          expect(pending[1]!.context[0]!.text).toBe(text)
          expect(await ProjectMemoryOrganizer.run({ projectID })).toMatchObject({
            status: "idle",
            revision: 1,
            coveredOccurrenceIDs: ids,
          })
          expect(requests).toHaveLength(1)
          const rows = JSON.parse(requests[0]!.split("\n\nORDERED USER INPUTS AT CAPTURE\n\n").at(-1)!)
          const shared = {
            messageID: ids[0],
            role: "user",
            author: "user",
            textFromOccurrenceID: ids[0],
            attachments: [{ filename: "库位.csv", mime: "text/csv", reference: "<external-reference-omitted>" }],
          }
          expect(rows).toEqual([
            pending[0],
            { ...pending[1], context: [shared] },
            { ...pending[2], context: [shared, pending[2]!.context[1]] },
            pending[3],
          ])
          expect(rows[3].context[1].text).toBe(expanded)
          expect(ProjectMemory.read(projectID)).toMatchObject({
            status: "idle",
            revision: 1,
            pendingCount: 0,
            content: "# 南门交班，按箱登记\n",
          })
        } finally {
          streamSpy.mockRestore()
          configSpy.mockRestore()
          baseSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  }, 45_000)

  test.each(["ready", "leased"])("one startup wake drains several Organizer windows (%s)", async (state) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const owners: string[] = []
        for (let index = 0; index < 4; index++) {
          const session = await Session.create({ kind: "assistant", title: `Pending owner ${index}` })
          owners.push(session.id)
          const text = `Batch ${index}\n` + "原始材料".repeat(2100)
          await Session.persistMessage(userMessage(session.id, text, Date.now() + index,
            ProjectMemory.userInputExtra({ surface: "test.organizer.budget", literalText: text })))
        }
        await waitFor(() => Bus.TestHooks.outbox().length === 0, "Original publications did not settle")
        const pending = ProjectMemory.pending(projectID)
        expect(pending.map(entry => entry.sessionID)).toEqual(owners)
        if (state === "leased") {
          Database.immediateTransaction((db) =>
            ProjectMemory.beginOrganizerAttemptInTransaction(db, {
              projectID, leaseID: "departed-writer", expectedRevision: 0, leaseTtlMs: 1_000,
            }),
          )
        }
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(organizerModel())
        const config = {
          model: `${model.providerID}/${model.modelID}`,
          experimental: { memory: { enabled: true, organizer_input_token_budget: 12_000, document_token_limit: 9000 } },
        }
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(config as never)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(config as never)
        const called: string[] = []
        const streamSpy = mockPreparedStream(async (input) => {
          const index = called.length
          if (!input.sessionID) throw new Error("Expected a session-bound organizer request")
          called.push(input.sessionID)
          return textOnlyLLMStream(JSON.stringify({
            baseRevision: index,
            coveredOccurrenceIDs: [pending[index]!.occurrenceID],
            ...(index === 0 ? { disposition: "organized", markdown: "# Active decisions" } : { disposition: "unchanged" }),
          }))
        })
        try {
          ProjectMemoryOrganizer.init()
          await waitFor(
            () => ProjectMemory.read(projectID).revision === 4 && Bus.TestHooks.outbox().length === 0,
            "Backlog did not drain",
            12_000,
          )
          expect(called).toEqual(owners)
          expect(ProjectMemory.read(projectID)).toMatchObject({
            revision: 4, status: "idle", pendingCount: 0, content: "# Active decisions\n",
          })
        } finally {
          streamSpy.mockRestore()
          configSpy.mockRestore()
          baseSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  }, 45_000)

  test("consumes the queued config-generation redrive after an in-flight Organizer lease is revoked", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Organizer config-generation redrive" })
        await Session.persistMessage(
          userMessage(
            session.id,
            "Retain the current model generation after configuration changes.",
            25_001,
            ProjectMemory.userInputExtra({
              surface: "test.organizer.config-redrive",
              literalText: "Retain the current model generation after configuration changes.",
            }),
          ),
        )
        const pending = ProjectMemory.pending(Instance.project.id)
        const candidate = JSON.stringify({
          baseRevision: 0,
          coveredOccurrenceIDs: pending.map((entry) => entry.occurrenceID),
          disposition: "organized",
          markdown: "# Project context\n\nThe current model generation owns organized Project memory.",
        })
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(organizerModel())
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue({
          model: `${model.providerID}/${model.modelID}`,
          experimental: { memory: { enabled: true } },
        } as never)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue({
          model: `${model.providerID}/${model.modelID}`,
        } as never)
        let releaseFirst!: () => void
        const firstHeld = new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
        let firstStarted!: () => void
        const started = new Promise<void>((resolve) => {
          firstStarted = resolve
        })
        let streamCalls = 0
        const streamSpy = mockPreparedStream(async () => {
          streamCalls += 1
          if (streamCalls === 1) {
            firstStarted()
            await firstHeld
          }
          return textOnlyLLMStream(candidate)
        })
        try {
          ProjectMemoryOrganizer.init()
          await started
          await waitFor(
            () => ProjectMemory.read(Instance.project.id).status === "organizing",
            "Organizer did not acquire its first durable lease",
          )

          await GlobalBus.emitAndWait("event", {
            directory: project.path,
            payload: { type: Config.Event.ProjectChanged.type, properties: await Config.get() },
          })
          await waitFor(
            () =>
              ProjectMemory.read(Instance.project.id).status === "retry_wait" &&
              Bus.TestHooks.outbox().length === 0,
            "Config change did not revoke the old lease and deliver its queued redrive",
          )
          releaseFirst()
          await waitFor(
            () => {
              const snapshot = ProjectMemory.read(Instance.project.id)
              return snapshot.revision === 1 && snapshot.pendingCount === 0 && snapshot.status === "idle"
            },
            "Queued Organizer redrive did not settle the pending occurrence",
            15_000,
          )
          expect({ streamCalls, memory: ProjectMemory.read(Instance.project.id) }).toMatchObject({
            streamCalls: 2,
            memory: {
              revision: 1,
              pendingCount: 0,
              status: "idle",
              content: expect.stringContaining("current model generation"),
            },
          })
        } finally {
          releaseFirst()
          streamSpy.mockRestore()
          baseSpy.mockRestore()
          configSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  }, 60_000)

  test("instance disposal cancels an in-flight Organizer run and releases its durable owner for the next attempt", async () => {
    // The Organizer runs as instance background work: the request's own
    // durable delivery settles immediately, and teardown — not a
    // protocol-publication gate — is what ends an in-flight run. What must
    // survive that cancellation is the durable owner state: the lease is
    // released with a retry_wait status, so the next request or project open
    // simply takes its own attempt.
    await using project = await memoryProject()
    let projectID!: string
    let cancelled = false
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        projectID = Instance.project.id
        const session = await Session.create({ kind: "assistant", title: "Organizer shutdown settlement" })
        await Session.persistMessage(
          userMessage(
            session.id,
            "Retain the exact shutdown settlement contract.",
            30_001,
            ProjectMemory.userInputExtra({
              surface: "test.organizer.shutdown",
              literalText: "Retain shutdown settlement",
            }),
          ),
        )
        const resolvedModel = organizerModel()
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(resolvedModel)
        let streamStarted!: () => void
        const started = new Promise<void>((resolve) => {
          streamStarted = resolve
        })
        const streamSpy = mockPreparedStream(async (input) => {
          streamStarted()
          const physicalStream = new Promise<string>((_, reject) => {
            input.abort.addEventListener(
              "abort",
              () => {
                cancelled = true
                reject(input.abort.reason)
              },
              { once: true },
            )
          })
          void physicalStream.catch(() => undefined)
          return {
            text: physicalStream,
            textStream: (async function* () {
              yield await physicalStream
            })(),
            stream: (async function* () {
              yield { type: "start" as const }
              yield { type: "text-delta" as const, id: "text-1", text: await physicalStream }
            })(),
          } as never
        })
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue({
          model: `${model.providerID}/${model.modelID}`,
          experimental: { memory: { enabled: true } },
        } as never)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue({
          model: `${model.providerID}/${model.modelID}`,
        } as never)
        try {
          ProjectMemoryOrganizer.init()
          await started
          // The run holds its durable attempt lease while its model turn is
          // in flight; the triggering request settled long ago.
          expect(ProjectMemory.read(projectID)).toMatchObject({ revision: 0, pendingCount: 1 })
        } finally {
          baseSpy.mockRestore()
          configSpy.mockRestore()
          streamSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })

    await Instance.disposeAll()
    expect(cancelled).toBe(true)
    // The durable owner settled for the next attempt: no live Organizer lease,
    // the pending input intact, the document unchanged.
    const deadline = Date.now() + 10_000
    for (;;) {
      const snapshot = ProjectMemory.read(projectID)
      if (snapshot.status === "retry_wait") {
        expect(snapshot).toMatchObject({ revision: 0, pendingCount: 1, status: "retry_wait" })
        break
      }
      if (Date.now() > deadline) throw new Error(`Organizer owner never settled: ${snapshot.status}`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  })

  test("injects a capacity notice that requires a visible user prompt without delegating organization to the main agent", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Capacity notice" })
        Database.transaction((db) =>
          ProjectMemory.setStatusInTransaction(db, {
            projectID: Instance.project.id,
            status: "capacity_reached",
            generation: "capacity-generation",
            message: "Project MEMORY.MD reached its 10,000-token capacity. Please run memory organization.",
          }),
        )
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue({
          experimental: { memory: { enabled: true, auto_inject: true, token_budget: 10_000 } },
        } as never)
        try {
          const section = await MemoryInjection.systemPromptSection({
            projectID: Instance.project.id,
            sessionID: session.id,
            memoryToolAvailable: true,
          })
          expect(section).toContain("Project MEMORY.MD reached its 10,000-token capacity")
          expect(section).toContain("Tell the user in your next visible response")
          expect(section).toContain("Do not organize it yourself")
        } finally {
          configSpy.mockRestore()
        }
      },
    })
  })

  test("captures attachment-only input and direct occurrences with stable canonical metadata", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Attachment work" })
        const literalInput = "Use the attached notes only"
        const info: Message.User = {
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "assistant",
          model,
          time: { created: 5_000 },
          extra: ProjectMemory.userInputExtra({ surface: "test.attachment", literalText: literalInput }),
        }
        await Session.persistMessage({
          info,
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: info.id,
              type: "file",
              mime: "text/plain",
              filename: "notes.txt",
              url: "https://example.invalid/private?token=secret",
            },
            {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: info.id,
              type: "text",
              text: "host-expanded-file-content password=must-not-copy",
            },
          ],
        })
        Database.transaction((db) =>
          ProjectMemory.captureOccurrenceInTransaction(db, {
            occurrenceKind: "interaction_reply",
            occurrenceID: "interaction-stable-1",
            projectID: Instance.project.id,
            sessionID: session.id,
            surface: "interaction.question",
            timeCreated: 6_000,
            text: "Structured answer",
          }),
        )
        const document = ProjectMemory.read(Instance.project.id)
        expect(document.pendingCount).toBe(2)
        const pendingText = JSON.stringify(ProjectMemory.pending(Instance.project.id))
        expect(pendingText).toContain("notes.txt")
        expect(pendingText).toContain("text/plain")
        expect(pendingText).toContain("<external-reference-omitted>")
        expect(pendingText).toContain(literalInput)
        const captured = Database.use((db) =>
          db
            .select({ content: MemoryChunkTable.content })
            .from(MemoryChunkTable)
            .where(eq(MemoryChunkTable.project_id, Instance.project.id))
            .all()
            .map((row) => JSON.parse(row.content))
            .find((entry) => entry.occurrenceKind === "message"),
        )
        expect(captured.text).toBe(literalInput)
        expect(pendingText).toContain("interaction-stable-1")
        expect(pendingText).toContain("Structured answer")
      },
    })
  })

  test("captures direct user Task creation and trusted HTTP interaction input while service calls stay internal", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        EngineService.init()
        const direct = await taskFixture("Direct user task", "user")
        await taskFixture("Mission task", "mission")
        expect(JSON.stringify(ProjectMemory.pending(Instance.project.id))).toContain("Create Direct user task")
        expect(ProjectMemory.read(Instance.project.id).pendingCount).toBe(1)

        const requestID = Identifier.ascending("question")
        const waiting = Question.ask({
          sessionID: direct.root.id,
          requestID,
          questions: [{ header: "Choice", question: "Which option?", options: [] }],
        })
        let interaction
        for (let attempt = 0; attempt < 80; attempt += 1) {
          interaction = findInteractionByExternal(requestID)
          if (interaction) break
          await Bun.sleep(25)
        }
        expect(interaction?.status).toBe("pending")

        await EngineService.replyInteraction(interaction!.id, { answers: [["internal"]], autoReply: false })
        expect(await waiting).toEqual([["internal"]])
        expect(ProjectMemory.read(Instance.project.id).pendingCount).toBe(1)

        const routeRequestID = Identifier.ascending("question")
        const routeWaiting = Question.ask({
          sessionID: direct.root.id,
          requestID: routeRequestID,
          questions: [{ header: "Route", question: "Answer through HTTP?", options: [] }],
        })
        for (let attempt = 0; attempt < 80 && !findInteractionByExternal(routeRequestID); attempt += 1) {
          await Bun.sleep(25)
        }
        const response = await QuestionRoutes().request(`/${routeRequestID}/reply`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ answers: [["operator answer password=route-secret"]] }),
        })
        if (response.status !== 200) throw new Error(await response.text())
        expect(await routeWaiting).toEqual([["operator answer password=route-secret"]])
        const document = ProjectMemory.read(Instance.project.id)
        expect(document.pendingCount).toBe(2)
        const pendingText = JSON.stringify(ProjectMemory.pending(Instance.project.id))
        expect(pendingText).toContain("password=<redacted>")
        expect(pendingText.includes("route-secret")).toBe(false)
        const rawLedger = Database.use((db) =>
          db
            .select({ content: MemoryChunkTable.content })
            .from(MemoryChunkTable)
            .where(eq(MemoryChunkTable.project_id, Instance.project.id))
            .all()
            .map((row) => row.content)
            .join("\n"),
        )
        expect(rawLedger.includes("route-secret")).toBe(false)
      },
    })
  })

  test("commits one authoritative permission reply when the HTTP decision is repeated with different text", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        EngineService.init()
        const task = await taskFixture("Permission memory")
        const pending = await pendingPermission(task.root.id, "duplicate")
        await waitFor(
          () => findInteractionByExternal(pending.request.id)?.status === "pending",
          "permission interaction was not projected",
        )

        const reply = async (message: string) => {
          const response = await PermissionRoutes().request(`/${pending.request.id}/reply`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ decision: "allow_once", actorID: "operator", message }),
          })
          if (response.status !== 200) throw new Error(await response.text())
          return response.json()
        }
        await reply("approve password=winner-secret")
        await reply("approve password=loser-secret")
        expect(await pending.execution).toBe("ok")
        await waitFor(() => Bus.TestHooks.outbox().length === 0, "permission reply outbox did not converge")

        const decisions = (await PermissionAuthority.history()).filter((row) => row.event_type === "allowed_once")
        const document = ProjectMemory.read(Instance.project.id)
        expect(decisions).toHaveLength(1)
        expect(document.pendingCount).toBe(1)
        const pendingText = JSON.stringify(ProjectMemory.pending(Instance.project.id))
        expect(pendingText).toContain("password=<redacted>")
        expect(pendingText.includes("winner-secret")).toBe(false)
        expect(pendingText.includes("loser-secret")).toBe(false)
        expect(findInteractionByExternal(pending.request.id)?.status).toBe("answered")
      },
    })
  })

  test("recovers a committed question reply and its memory occurrence after interruption before durable delivery", async () => {
    await using project = await memoryProject()
    let requestID = ""
    let waitingOutcome: Promise<unknown> | undefined
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        EngineService.init()
        const task = await taskFixture("Question recovery memory")
        requestID = Identifier.ascending("question")
        const waiting = Question.ask({
          sessionID: task.root.id,
          requestID,
          questions: [{ header: "Recovery", question: "Continue?", options: [] }],
        })
        waitingOutcome = waiting.catch((error) => error)
        await waitFor(() => findInteractionByExternal(requestID)?.status === "pending", "question was not projected")
        await waitFor(() => Bus.TestHooks.outbox().length === 0, "precondition outbox did not drain")

        using _interruption = Question.TestHooks.failAfterNextUserOutboxCommit()
        using _suppressedDrain = Bus.TestHooks.suppressAutomaticDurableDrain()
        const response = await QuestionRoutes().request(`/${requestID}/reply`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ answers: [["recover password=recovery-secret"]] }),
        })
        expect(response.status).toBe(500)
        expect(
          Bus.TestHooks.outbox().some(
            (row) => row.event_type === Question.Event.Replied.type && row.occurrence_id.startsWith("bus-occurrence:"),
          ),
        ).toBe(true)
        expect(findInteractionByExternal(requestID)?.status).toBe("pending")
      },
    })

    await Instance.disposeAll()
    void waitingOutcome
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        EngineService.init()
        Bus.resumeDurablePublications()
        await waitFor(() => Bus.TestHooks.outbox().length === 0, "recovered question outbox did not converge")
        expect(findInteractionByExternal(requestID)?.status).toBe("answered")
        const document = ProjectMemory.read(Instance.project.id)
        expect(document.pendingCount).toBe(1)
        const pendingText = JSON.stringify(ProjectMemory.pending(Instance.project.id))
        expect(pendingText).toContain("password=<redacted>")
        expect(pendingText.includes("recovery-secret")).toBe(false)
      },
    })
  })

  test("records the literal channel answer through the real bound-task interaction path", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        EngineService.init()
        const task = await taskFixture("Channel memory", "mission", {
          platform: "slack",
          channel: "memory-channel",
          thread: "memory-thread",
        })
        const requestID = Identifier.ascending("question")
        const waiting = Question.ask({
          sessionID: task.root.id,
          requestID,
          questions: [{ header: "Channel", question: "Your answer?", options: [] }],
        })
        await waitFor(
          () => findInteractionByExternal(requestID)?.status === "pending",
          "channel question was not projected",
        )
        const result = await ChannelIngress.message({
          platform: "slack",
          channel: "memory-channel",
          thread: "memory-thread",
          text: "channel answer password=channel-secret",
          request_id: `channel-memory-${requestID}`,
          allow_create: false,
        })
        expect(result.kind).toBe("interaction")
        expect(await waiting).toEqual([["channel answer password=channel-secret"]])
        const document = ProjectMemory.read(Instance.project.id)
        expect(document.pendingCount).toBe(1)
        const pendingText = JSON.stringify(ProjectMemory.pending(Instance.project.id))
        expect(pendingText).toContain("password=<redacted>")
        expect(pendingText.includes("channel-secret")).toBe(false)
      },
    })
  })

  test("project-memory route reports workspace .opencorvus/MEMORY.md presence cleanly with HTTP 200", async () => {
    await using project = await memoryProject()
    const headers = { "x-opencorvus-directory": project.path }
    const memoryPath = path.join(project.path, ".opencorvus", "MEMORY.md")

    const absentRes = await Server.App().request("/experimental/project-memory", { headers })
    expect(absentRes.status).toBe(200)
    expect(await absentRes.json()).toMatchObject({
      filename: "MEMORY.MD",
      scope: "project",
      hasWorkspaceMemory: false,
    })

    await fs.mkdir(path.dirname(memoryPath), { recursive: true })
    await fs.writeFile(memoryPath, "   \n\t\n", "utf8")
    const blankRes = await Server.App().request("/experimental/project-memory", { headers })
    expect(blankRes.status).toBe(200)
    expect((await blankRes.json()).hasWorkspaceMemory).toBe(false)

    await fs.writeFile(memoryPath, "- Always run focused tests before finishing.\n", "utf8")
    const presentRes = await Server.App().request("/experimental/project-memory", { headers })
    expect(presentRes.status).toBe(200)
    expect((await presentRes.json()).hasWorkspaceMemory).toBe(true)
  })

  test("organizes Project MEMORY.MD via ContextBudget default window when a custom model omits context limits", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Custom model memory organizer" })
        const text = "部署前先核对回滚开关。"
        await Session.persistMessage(
          userMessage(
            session.id,
            text,
            Date.now(),
            ProjectMemory.userInputExtra({ surface: "test.organizer.custom-model", literalText: text }),
          ),
        )
        const projectID = Instance.project.id
        const pending = ProjectMemory.pending(projectID)
        expect(pending).toHaveLength(1)
        const customModel: ProviderType.Model = {
          ...organizerModel(),
          providerID: "custom-gw",
          id: "custom-no-limit",
          limit: { context: 0, output: 0 },
        }
        const config = {
          model: "custom-gw/custom-no-limit",
          experimental: { memory: { enabled: true } },
        }
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(customModel)
        const configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(config as never)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(config as never)
        const streamSpy = mockPreparedStream(async () =>
          textOnlyLLMStream(
            JSON.stringify({
              baseRevision: 0,
              coveredOccurrenceIDs: [pending[0]!.occurrenceID],
              disposition: "organized",
              markdown: "# 部署约定\n- 部署前先核对回滚开关。",
            }),
          ),
        )
        try {
          expect(await ProjectMemoryOrganizer.run({ projectID })).toMatchObject({
            status: "idle",
            revision: 1,
            coveredOccurrenceIDs: [pending[0]!.occurrenceID],
          })
          expect(ProjectMemory.read(projectID)).toMatchObject({
            status: "idle",
            revision: 1,
            pendingCount: 0,
            content: "# 部署约定\n- 部署前先核对回滚开关。\n",
          })
        } finally {
          streamSpy.mockRestore()
          configSpy.mockRestore()
          baseSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  })

  test("reports model_context_incompatible when explicit model context or compaction cap cannot fit MEMORY.MD", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Small window memory organizer" })
        const text = "记录这条长期约束。"
        await Session.persistMessage(
          userMessage(
            session.id,
            text,
            Date.now(),
            ProjectMemory.userInputExtra({ surface: "test.organizer.small-limit", literalText: text }),
          ),
        )
        const projectID = Instance.project.id

        const smallDeclaredModel: ProviderType.Model = {
          ...organizerModel(),
          limit: { context: 8_000, output: 2_000 },
        }
        const baseConfig = {
          model: `${model.providerID}/${model.modelID}`,
          experimental: { memory: { enabled: true, document_token_limit: 9_000 } },
        }
        let modelSpy = spyOn(Provider, "getModel").mockResolvedValue(smallDeclaredModel)
        let configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(baseConfig as never)
        let baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(baseConfig as never)
        try {
          expect(await ProjectMemoryOrganizer.run({ projectID })).toEqual({
            status: "model_context_incompatible",
            revision: 0,
          })
          expect(ProjectMemory.read(projectID).status).toBe("model_context_incompatible")
        } finally {
          configSpy.mockRestore()
          baseSpy.mockRestore()
          modelSpy.mockRestore()
        }

        const cappedCustomModel: ProviderType.Model = {
          ...organizerModel(),
          limit: { context: 0, output: 0 },
        }
        const cappedConfig = {
          model: `${model.providerID}/${model.modelID}`,
          compaction: { max_context_tokens: 4_000 },
          experimental: { memory: { enabled: true, document_token_limit: 9_000 } },
        }
        modelSpy = spyOn(Provider, "getModel").mockResolvedValue(cappedCustomModel)
        configSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(cappedConfig as never)
        baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(cappedConfig as never)
        try {
          expect(await ProjectMemoryOrganizer.run({ projectID })).toEqual({
            status: "model_context_incompatible",
            revision: 0,
          })
          expect(ProjectMemory.read(projectID).status).toBe("model_context_incompatible")
        } finally {
          configSpy.mockRestore()
          baseSpy.mockRestore()
          modelSpy.mockRestore()
        }
      },
    })
  })
})
