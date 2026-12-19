import { expect, test } from "bun:test"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Tool } from "@/tool/tool"
import { Message } from "@/session/message"
import { createGenomeMicroToolInfo } from "@/rsi/micro-tool-provider"
import { verifyMicroTool } from "@/rsi/verifiers/micro-tool"
import { rsiProject } from "./project"

test("a compiled micro tool preserves independent typed receipts through the script worker", async () => {
  await using project = await rsiProject("typed-receipts")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant" })
      const toolID = "measure_value"
      const tool = await createGenomeMicroToolInfo({
        spec: {
          id: toolID,
          description: "Return the supplied JSON value",
          readonly: true,
          timeout_ms: 15000,
          parameters: { type: "object", required: ["value"], properties: { value: {} } },
        },
        source: "project",
        code: "return args.value",
      }).init()
      const executionAuthority = await resolveSessionExecutionAuthority({
        sessionID: session.id,
        projectID: Instance.project.id,
        expected: { kind: "conversation" },
      })
      const parts: Message.ToolPart[] = []
      const categories = ["normal", "normal", "boundary", "domain_error", "holdout"] as const
      const cases = [{ value: 4 }, { value: 4 }, false, { error: "outside" }, "42"].map((value, index) => ({
        input: { value },
        expectedOutput: value,
        category: categories[index]!,
        expectedEffects: [],
      }))
      for (const item of cases) {
        const messageID = Identifier.ascending("message"),
          callID = Identifier.ascending("call")
        const result = await tool.execute(item.input, {
          agent: "coding",
          sessionID: session.id,
          messageID,
          callID,
          executionAuthority,
          executionSurface: Tool.executionSurface([toolID], []),
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
        })
        parts.push(
          Message.ToolPart.parse({
            id: Identifier.ascending("part"),
            messageID,
            sessionID: session.id,
            type: "tool",
            tool: toolID,
            callID,
            state: { ...result, input: item.input, status: "completed", time: { start: 1, end: 2 } },
          }),
        )
      }
      const receipt = verifyMicroTool({ kind: "micro_tool", toolID, cases }, parts, [], project.path)
      expect(receipt.pass).toBe(true)
      expect(receipt.cases.map((c) => c.part)).toEqual(parts.map((p) => p.id))
    },
  })
}, 30000)
