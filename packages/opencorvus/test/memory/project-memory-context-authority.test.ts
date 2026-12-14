import { afterEach, expect, spyOn, test } from "bun:test"
import { EffectiveConfig } from "../../src/config/effective"
import { Identifier } from "../../src/id/id"
import { Memory } from "../../src/memory"
import { MemoryInjection } from "../../src/memory/injection"
import { ProjectMemory } from "../../src/memory/project-memory"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionEventLog } from "../../src/session/event-log"
import { SessionLoop } from "../../src/session/loop"
import { MessageStore } from "../../src/session/message-store"
import { SessionRuntimeContext } from "../../src/session/runtime-context"
import { Database } from "../../src/storage/db"
import { MemoryTool } from "../../src/tool/memory"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("dynamic Project context preserves organized goals and identifies delivered conversation as Turn authority", async () => {
  await using project = await memoryProject("project-memory-turn-authority")
  let organizedProjectID = ""
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Current Work" })
    const peer = await Session.create({ kind: "assistant", title: "Same Project peer" })
    const queuedID = Identifier.ascending("message")
    const text = "Add an exact warehouse filter to the current report."
    await Session.persistMessage({
      info: {
        id: queuedID, sessionID: session.id, role: "user", author: "user",
        agent: "work", model: { providerID: "test", modelID: "memory-authority" },
        time: { created: Date.now() }, pendingDelivery: true,
        extra: ProjectMemory.userInputExtra({ surface: "session.prompt", literalText: text }),
      },
      parts: [{ id: Identifier.ascending("part"), messageID: queuedID, sessionID: session.id, type: "text", text }],
    })
    const projectID = Instance.project.id
    organizedProjectID = projectID
    const markdown = "# Project goals\n\nThe user requested an exact warehouse filter.\n"
    Database.transaction(db => {
      ProjectMemory.beginOrganizerAttemptInTransaction(db, { projectID, leaseID: "context-authority", expectedRevision: 0 })
      ProjectMemory.commitOrganizationInTransaction(db, {
        projectID, leaseID: "context-authority", baseRevision: 0,
        coveredOccurrenceIDs: [queuedID], markdown,
      })
    })
    const config = spyOn(EffectiveConfig, "effective").mockResolvedValue({
      experimental: { memory: { enabled: true, auto_inject: true, token_budget: 10_000 } },
    } as never)
    try {
      for (const sessionID of [session.id, peer.id]) {
        for (const memoryToolAvailable of [true, false]) {
          const { text: context } = await SessionLoop.TestHooks.projectMemoryContext({ projectID, sessionID, memoryToolAvailable })
          expect(context).toContain(markdown.trim())
          expect(context).toContain("Derive work and live progress from the delivered conversation")
          expect(context).toContain("latest explicit user corrections")
          expect(context).toContain("Report saved status only with current evidence from the named store")
        }
      }
      expect(ProjectMemory.read(projectID)).toMatchObject({ revision: 1, content: markdown, pendingCount: 0 })
      expect((await MessageStore.get({ sessionID: session.id, messageID: queuedID })).info)
        .toMatchObject({ id: queuedID, role: "user", pendingDelivery: true })
      config.mockResolvedValue({ experimental: { memory: { enabled: true, auto_inject: false } } } as never)
      const pointer = await MemoryInjection.systemPromptSection({ projectID, sessionID: session.id, memoryToolAvailable: true })
      expect(pointer).toContain("Project MEMORY.MD is available through memory.project_read")
      expect(pointer).toContain("Derive work and live progress from the delivered conversation")
      expect(pointer).toContain("Background organization runs independently of semantic note writes")
    } finally {
      config.mockRestore()
    }
  } })
  await using independent = await memoryProject("project-memory-independent-authority")
  await Instance.provide({ directory: independent.path, fn: async () => {
    expect(new Set([organizedProjectID, Instance.project.id]).size).toBe(2)
    expect(ProjectMemory.read(Instance.project.id)).toMatchObject({ revision: 0, content: "", pendingCount: 0 })
    const memory = await MemoryTool.init()
    expect(memory.description).toMatch(/\bOrganizer\b.*\bautomatically\b/)
    expect(memory.description).toContain("`write` saves a separate semantic note")
  } })
})

test("a peer edit survives reopening, advances delivered context once and tracks deletion and compaction", async () => {
  await using project = await memoryProject("project-memory-change")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review" })
    const write = (content: string) => Memory.writeFile({
      projectId: projectID, source: "agent", title: "Capacity", kind: "note", key: "capacity", content,
    })
    const original = write("11 baskets")
    const first = SessionRuntimeContext.projectMemoryUpdate(sessionID, projectID, [])
    if (first.kind !== "baseline") throw new Error("Expected first Project memory observation")
    Database.immediateTransaction(first.commit)
    const messageID = Identifier.ascending("message")
    const text = "Plan this batch"
    await Session.persistMessage({
      info: {
        id: messageID, sessionID, role: "user", author: "user", agent: "work",
        model: { providerID: "test", modelID: "memory-change" }, time: { created: Date.now() },
        extra: ProjectMemory.userInputExtra({ surface: "session.prompt", literalText: text }),
      },
      parts: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text }],
    })
    const read = async () => [await MessageStore.get({ sessionID, messageID })]
    const observe = async () => SessionRuntimeContext.projectMemoryUpdate(sessionID, projectID, await read())
    expect((await observe()).kind).toBe("current")
    expect(write("8 baskets").id).toBe(original.id)
    Database.close()
    const changed = await observe()
    if (changed.kind !== "project_memory") throw new Error("Expected a saved-note update")
    const part = SessionRuntimeContext.buildContextPart({ sessionID, messageID, ...changed })
    await Session.beginAssistantReplyWithCommit({
      id: Identifier.ascending("message"), sessionID, role: "assistant", author: "work", agent: "work",
      parentID: messageID, acceptedInputMessageIDs: [messageID], time: { created: Date.now() },
      providerID: "test", modelID: "memory-change", path: { cwd: project.path, root: project.path },
      cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }, () => {}, [part])
    Database.close()
    const [delivered] = await read()
    expect(delivered!.parts).toMatchObject([
      { type: "text", text },
      { id: part.id, type: "text", kind: "context", source: "system", text: expect.stringContaining("saved notes changed") },
    ])
    expect((await observe()).kind).toBe("current")
    Memory.deleteFileInProject({ projectId: projectID, fileId: original.id })
    expect((await observe()).kind).toBe("project_memory")
    SessionEventLog.append({ sessionID, kind: "compaction_checkpoint", refID: messageID, payload: {} })
    expect(SessionRuntimeContext.projectMemoryUpdate(sessionID, projectID, []).kind).toBe("baseline")
  } })
})
