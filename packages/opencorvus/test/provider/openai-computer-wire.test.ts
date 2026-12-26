import { expect, test } from "bun:test"
import { openai } from "@ai-sdk/openai"
import { computerDeclaration } from "@/provider/computer-tool"
import { protocolCapabilities } from "@/provider/protocol-resolver"
import { checks, computerStream, model } from "../fixture/openai-computer"

type ComputerCall = {
  input: unknown
  toolName: string
  toolCallId: string
  providerExecuted?: boolean
}

test("Responses declares native computer and preserves multi-action order, checks and distinct identities", async () => {
  expect(protocolCapabilities(model).tools.nativeComputer).toBe(true)
  const actions = [
    { type: "click", button: "left", x: 12, y: 39 },
    { type: "type", text: "OpenCorvus" },
  ]
  const { body, calls } = await computerStream(
    [{ role: "user", content: "Fill the field" }],
    [...actions, { type: "scroll", x: 20, y: 30, scroll_x: -50, scroll_y: 64 }],
  )
  expect(body).toMatchObject({ tools: [{ type: "computer" }], stream: true, store: false })
  expect(calls).toMatchObject([
    {
      toolName: "computer_act",
      toolCallId: "call_01",
      providerMetadata: { openai: { itemId: "cu_01" } },
      input: {
        status: "completed",
        pendingSafetyChecks: checks,
        actions: [...actions, { type: "scroll", x: 20, y: 30, scrollX: -50, scrollY: 64 }],
      },
    },
  ])
})

test("the first Responses invocation can contain only a screenshot", async () => {
  const actions = [{ type: "screenshot" }]
  const { calls }: { calls: ComputerCall[] } = await computerStream([{ role: "user", content: "Observe" }], actions)
  expect(calls.map((call) => call.input)).toEqual([{ actions, pendingSafetyChecks: checks, status: "completed" }])
})

test("computer and hosted web search retain their separate execution owners in the same stream", async () => {
  const { calls }: { calls: ComputerCall[] } = await computerStream([{ role: "user", content: "Observe and search" }], [{ type: "screenshot" }], {
    computer_act: computerDeclaration(),
    web_search: openai.tools.webSearch(),
  })
  expect(calls.map((call) => [call.toolName, call.toolCallId, call.providerExecuted ? "server" : "local"])).toEqual([
    ["computer_act", "call_01", "local"],
    ["web_search", "ws_01", "server"],
  ])
})
