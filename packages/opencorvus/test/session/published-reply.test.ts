import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { isCompletedReplyToUserMessage, readReplyForAdmission } from "@/session/completed-reply"
import { SessionPrompt } from "@/session/prompt"
import { InteractiveArtifactTable, MessageTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { startControlledStreamingProvider, writeControlledProject } from "../fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("an artifact published before a silent stop completes its own input and replays as a success", async () => {
  await using project = await memoryProject()
  const model = { providerID: "publication", modelID: "local-stream" }
  const search = { name: "capability_search", arguments: { queries: ["publish_interactive_artifact"], exact_refs: [], limit: 1 } }
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [
      { id: "find", ...search },
      {
        id: "publish",
        name: "publish_interactive_artifact",
        arguments: {
          artifact: {
            schemaVersion: "1",
            title: "Inventory",
            content: { renderer: "document@1", markdown: "35 units" },
          },
        },
      },
      undefined,
      { id: "lookup", ...search },
    ],
    promptDeltas: [],
  })
  try {
    await writeControlledProject(project.path, model, provider.apiURL, { permission_mode: "full_access" })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Publication receipt" })
        const prompt = (messageID: string, text: string) => SessionPrompt.prompt({
          sessionID: session.id, messageID, author: "user", agent: "work", model, parts: [{ type: "text", text }],
        })
        const input = Identifier.ascending("message")
        const final = await prompt(input, "Publish an inventory document with the count of 35 units.")
        const record = Database.use(db => db.select({ payload: InteractiveArtifactTable.payload })
          .from(InteractiveArtifactTable)
          .innerJoin(MessageTable, eq(InteractiveArtifactTable.message_id, MessageTable.id))
          .where(eq(MessageTable.session_id, session.id)).get())
        expect(record?.payload).toMatchObject({ renderer: "document@1", markdown: "35 units" })
        expect(final.info.finish).toBe("stop")
        expect(isCompletedReplyToUserMessage(final, input)).toBe(true)
        expect(readReplyForAdmission(session.id, input, "success").reply?.info.id).toBe(final.info.id)
        expect(readReplyForAdmission(session.id, input, "retry").reply?.info.id).toBe(final.info.id)
        const next = await prompt(Identifier.ascending("message"), "Find out which tool published the document.")
        expect(provider.promptRequests()).toHaveLength(5)
        expect(next.info.error).toMatchObject({
          name: "APIError", data: { isRetryable: true, metadata: { code: "empty_response" } },
        })
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 60_000)
