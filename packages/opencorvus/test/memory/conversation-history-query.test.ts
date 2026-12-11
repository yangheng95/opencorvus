import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MemoryTool } from "@/tool/memory"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("history query matching and returned evidence use the same sanitized credential text", async () => {
  await using project = await memoryProject("history-query-boundary")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "History query boundary" })
      const messageID = Identifier.ascending("message")
      const partID = Identifier.ascending("part")
      const query = "public_lookup credential=synthetic-query-probe-76123"
      await Session.persistMessage({
        info: {
          id: messageID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "chat",
          model: { providerID: "test", modelID: "contract" },
          time: { created: 1000 },
        },
        parts: [{ id: partID, messageID, sessionID: session.id, type: "text", text: query }],
      })
      const tool = await MemoryTool.init()
      const result = await tool.execute(
        { action: "history_search", query, contextWindow: 0 },
        {
          sessionID: session.id,
          messageID,
          callID: `call-${partID}`,
          agent: "chat",
          messages: [],
          abort: new AbortController().signal,
          executionSurface: Tool.executionSurface([MemoryTool.id], []),
          extra: { projectID: Instance.project.id },
          metadata() {},
        },
      )
      const response = JSON.parse(result.output)
      expect(response.authority).toBe("historical_evidence_only")
      expect(response.query).toBe("public_lookup credential=<redacted>")
      expect(response.results.map((item: { messageID: string }) => item.messageID)).toEqual([messageID])
      expect(response.results[0].excerpt).toBe("public_lookup credential=<redacted>")
    },
  })
})
