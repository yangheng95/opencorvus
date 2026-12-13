import { afterEach, expect, spyOn, test } from "bun:test"
import { EffectiveConfig } from "../../src/config/effective"
import { Identifier } from "../../src/id/id"
import { MemoryInjection } from "../../src/memory/injection"
import { ProjectMemory } from "../../src/memory/project-memory"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { Database } from "../../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const progressAuthority =
  "For current execution progress and completion, use the delivered conversation, its latest valid Session checkpoint, and subsequent tool results. Project MEMORY.MD is a snapshot of captured user-input evidence, not a live execution ledger. An earlier snapshot's missing or unverified work state does not invalidate later observed results."

for (const memoryToolAvailable of [true, false]) {
  for (const autoInject of [true, false]) {
    test(`Project progress authority preserves captured evidence with memory tool ${memoryToolAvailable} and injection ${autoInject}`, async () => {
      await using project = await memoryProject(`progress-authority-${memoryToolAvailable}-${autoInject}`)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Inventory progress" })
          const projectID = Instance.project.id
          const messageID = Identifier.ascending("message")
          const text = "Run both inventory exports and deliver the verified report."
          await Session.persistMessage({
            info: {
              id: messageID,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "work",
              model: { providerID: "test", modelID: "memory-progress" },
              time: { created: Date.now() },
              extra: ProjectMemory.userInputExtra({ surface: "session.prompt", literalText: text }),
            },
            parts: [{ id: Identifier.ascending("part"), messageID, sessionID: session.id, type: "text", text }],
          })
          const markdown = "# Inventory\n\nOnly the initial request is evidenced; export execution is unverified.\n"
          Database.transaction((db) => {
            ProjectMemory.beginOrganizerAttemptInTransaction(db, {
              projectID,
              leaseID: "progress",
              expectedRevision: 0,
            })
            ProjectMemory.commitOrganizationInTransaction(db, {
              projectID,
              leaseID: "progress",
              baseRevision: 0,
              coveredOccurrenceIDs: [messageID],
              markdown,
            })
          })
          const config = spyOn(EffectiveConfig, "effective").mockResolvedValue({
            experimental: { memory: { enabled: true, auto_inject: autoInject, token_budget: 10_000 } },
          } as never)
          try {
            const context = await MemoryInjection.sessionPromptSection({
              projectID,
              sessionID: session.id,
              memoryToolAvailable,
            })
            if (autoInject || memoryToolAvailable) expect(context).toContain(progressAuthority)
            if (autoInject) expect(context).toContain(markdown.trim())
            if (memoryToolAvailable) {
              expect(context).toContain("This Project MEMORY.MD snapshot is frozen.")
              expect(context).toContain("verify with `search` using a short distinctive term")
              expect(context).toContain("Compare the notes with any projectDocument excerpt")
              expect(context).toContain("Follow the latest applicable explicit correction")
            }
            if (!autoInject && memoryToolAvailable)
              expect(context).toContain("Project MEMORY.MD is available through memory.project_read")
            if (!autoInject && !memoryToolAvailable) expect(context).toBe(null)
            expect(ProjectMemory.read(projectID)).toMatchObject({ revision: 1, content: markdown, pendingCount: 0 })
            expect(
              await MemoryInjection.sessionPromptSection({ projectID, sessionID: session.id, memoryToolAvailable }),
            ).toBe(context)
          } finally {
            config.mockRestore()
          }
        },
      })
    })
  }
}
