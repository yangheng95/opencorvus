import type { LanguageModelV4StreamPart } from "@ai-sdk/provider"
import { z } from "zod"
import { expect, test } from "bun:test"
import { createOpenAI } from "@ai-sdk/openai"
import type { Provider } from "../src/provider/provider"
import { resolveProtocol } from "../src/provider/protocol-resolver"
import { Message } from "../src/session/message"

const text = "Exports are complete. Continue by validating and delivering the saved reports."
const nativeMetadata = { openai: { itemId: "msg_summary_helper", phase: "final_answer" } }

function model(npm = "@ai-sdk/openai", id = "gpt-6.1-sol") {
  const providerID = npm === "@ai-sdk/azure" ? "azure" : npm === "@ai-sdk/anthropic" ? "anthropic" : "openai"
  return { id, providerID, api: { id, ...resolveProtocol({ providerID, npm }), url: "https://example.invalid/v1" } } as Provider.Model
}

function history(summary: boolean, phase = "final_answer"): Message.WithParts[] {
  return [
    {
      info: {
        id: "msg_checkpoint",
        sessionID: "ses_phase",
        parentID: "msg_user",
        role: "assistant",
        author: summary ? "compaction" : "work",
        agent: summary ? "compaction" : "work",
        modelID: "gpt-6.1-sol",
        providerID: "openai",
        protocol: "openai-responses",
        summary,
        finish: "stop",
        time: { created: 1, completed: 2 },
        path: { cwd: "/phase", root: "/phase" },
        cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      parts: [
        {
          id: "prt_text",
          messageID: "msg_checkpoint",
          sessionID: "ses_phase",
          type: "text",
          text,
          metadata: { openai: { itemId: "msg_summary_helper", phase } },
        },
      ],
    },
  ]
}

for (const target of [model(), model("@ai-sdk/openai", "another-responses-model"), model("@ai-sdk/azure")]) {
  test(`valid compaction text is continuing commentary for ${target.api.npm}/${target.id}`, async () => {
    const source = history(true)
    const messages = await Message.toModelMessages(source, target)
    expect(messages).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text,
            providerOptions: {
              openai: { phase: "commentary" },
              ...(target.api.npm === "@ai-sdk/azure" ? { azure: { phase: "commentary" } } : {}),
            },
          },
        ],
      },
    ])
    expect((source[0]!.parts[0] as Message.TextPart).metadata).toEqual(nativeMetadata)
  })
}

for (const phase of ["commentary", "final_answer"]) {
  test(`ordinary assistant ${phase} retains its native phase and identity`, async () => {
    const messages = await Message.toModelMessages(history(false, phase), model())
    expect(messages).toEqual([
      {
        role: "assistant",
        content: [{ type: "text", text, providerOptions: { openai: { itemId: "msg_summary_helper", phase } } }],
      },
    ])
  })
}

test("other provider compaction carries its original visible text", async () => {
  const messages = await Message.toModelMessages(history(true), model("@ai-sdk/anthropic", "claude-contract"))
  expect(messages).toEqual([{ role: "assistant", content: [{ type: "text", text }] }])
})

test("installed Responses streaming serializer sends checkpoint commentary on the actual request", async () => {
  const packet = z.object({ input: z.unknown(), stream: z.boolean() })
  let body!: z.output<typeof packet>
  const sdk = createOpenAI({
    apiKey: "local-phase-contract",
    baseURL: "http://phase-contract.invalid/v1",
    fetch: Object.assign(async (_url: RequestInfo | URL, init?: RequestInit) => {
      body = packet.parse(JSON.parse(String(init?.body)))
      const terminal = {
        type: "response.completed",
        response: {
          id: "resp_phase_contract",
          created_at: 1,
          model: "phase-contract",
          status: "completed",
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          },
        },
      }
      return new Response(`data: ${JSON.stringify(terminal)}\n\n`, { headers: { "content-type": "text/event-stream" } })
    }, { preconnect: fetch.preconnect }),
  }).responses("phase-contract")
  const projected = await Message.toModelMessages(history(true), model())
  const response = await sdk.doStream({
    prompt: projected as Parameters<typeof sdk.doStream>[0]["prompt"],
    providerOptions: { openai: { store: false } },
  })
  const events: LanguageModelV4StreamPart[] = []
  for await (const event of response.stream) events.push(event)
  expect(body.input).toEqual([{ role: "assistant", content: text, phase: "commentary" }])
  expect(body.stream).toBe(true)
  expect(events.at(-1)?.type).toBe("finish")
})
