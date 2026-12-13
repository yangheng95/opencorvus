import { afterEach, expect, spyOn, test } from "bun:test"
import { EffectiveConfig } from "../../src/config/effective"
import { Identifier } from "../../src/id/id"
import { MemoryInjection } from "../../src/memory/injection"
import { ProjectMemory } from "../../src/memory/project-memory"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionLoop } from "../../src/session/loop"
import { MessageStore } from "../../src/session/message-store"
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
          const context = await SessionLoop.TestHooks.projectMemoryContext({ projectID, sessionID, memoryToolAvailable })
          expect(context).toContain(markdown.trim())
          expect(context).toContain("Derive the work for this Turn from the delivered conversation and its execution contract.")
          expect(context).toContain("Project MEMORY.MD may already describe goals from user inputs still awaiting delivery, or work in another Session.")
          expect(context).toContain("Report a fact as saved or unsaved only with current evidence for that fact and storage location.")
        }
      }
      expect(ProjectMemory.read(projectID)).toMatchObject({ revision: 1, content: markdown, pendingCount: 0 })
      expect((await MessageStore.get({ sessionID: session.id, messageID: queuedID })).info)
        .toMatchObject({ id: queuedID, role: "user", pendingDelivery: true })
      config.mockResolvedValue({ experimental: { memory: { enabled: true, auto_inject: false } } } as never)
      const pointer = await MemoryInjection.systemPromptSection({ projectID, sessionID: session.id, memoryToolAvailable: true })
      expect(pointer).toContain("Project MEMORY.MD is available through memory.project_read")
      expect(pointer).toContain("Act on remembered requested work when the delivered conversation or its execution contract requests it.")
      expect(pointer).toContain("Background organization runs independently of your tool calls.")
    } finally {
      config.mockRestore()
    }
  } })
  await using independent = await memoryProject("project-memory-independent-authority")
  await Instance.provide({ directory: independent.path, fn: async () => {
    expect(new Set([organizedProjectID, Instance.project.id]).size).toBe(2)
    expect(ProjectMemory.read(Instance.project.id)).toMatchObject({ revision: 0, content: "", pendingCount: 0 })
    const memory = await MemoryTool.init()
    expect(memory.description).toContain("The Organizer processes eligible user inputs automatically")
    expect(memory.description).toContain("`write` saves a separate semantic note")
  } })
})
