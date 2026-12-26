import { createOpenAI } from "@ai-sdk/openai"
import { streamText, type ModelMessage, type ToolSet, type TypedToolCall, type PrepareStepFunction } from "ai"
import { computerDeclaration, computerRequestMetadata } from "@/provider/computer-tool"
import type { Provider } from "@/provider/provider"
import { ProviderLLM } from "@/provider/llm"
import { normalizeOpenAIReplayBody } from "@/provider/provider-fetch"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { PNG } from "pngjs"

export const model = {
  id: "gpt-5.4",
  providerID: "openai",
  name: "Computer contract",
  limit: { context: 100000, output: 4096 },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  api: { id: "gpt-5.4", npm: "@ai-sdk/openai", protocol: "openai-responses", url: "https://api.openai.com/v1" },
  capabilities: { input: { text: true, image: true }, reasoning: true, toolcall: true },
  options: {},
} as Provider.Model

export const checks = [
  { id: "check-a", code: "sensitive_domain", message: "Confirm this site" },
  { id: "check-b", code: "untrusted_content", message: "Confirm this action" },
]
export const target = {
  desktopSessionId: "cs_test",
  controlId: "control-1",
  observationId: "snap-1",
  scope: "window",
  pid: 7,
  windowId: "9007199254740993",
} as const
export const metadata = (callId: string) =>
  computerRequestMetadata(callId, { openai: { itemId: "item_" + callId } }, target)
export const screenshotInput = { status: "completed", actions: [{ type: "screenshot" }], pendingSafetyChecks: checks }

export const pixels = PNG.sync.write(new PNG({ width: 48, height: 32 }))

export async function conversation() {
  const session = await Session.create({ kind: "assistant", title: "Desktop observation" })
  const user = Message.User.parse(
    await Session.updateMessage({
      id: Identifier.ascending("message"),
      sessionID: session.id,
      role: "user",
      author: "user",
      agent: "coding",
      time: { created: Date.now() },
      model: { providerID: model.providerID, modelID: model.id },
    }),
  )
  const assistant = Message.Assistant.parse({
    id: Identifier.ascending("message"),
    parentID: user.id,
    sessionID: session.id,
    role: "assistant",
    author: "coding",
    agent: "coding",
    path: { cwd: Instance.directory, root: Instance.worktree },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: model.id,
    providerID: model.providerID,
    protocol: model.api.protocol,
    time: { created: Date.now() },
  })
  return { session, user, assistant }
}

export function startComputerStream(
  messages: ModelMessage[],
  actions: unknown[],
  tools: ToolSet,
  prepareStep?: PrepareStepFunction<ToolSet>,
) {
  const item = {
    type: "computer_call",
    id: "cu_01",
    call_id: "call_01",
    status: "completed",
    actions,
    pending_safety_checks: checks,
  }
  const output = tools.web_search
    ? [
        item,
        { type: "web_search_call", id: "ws_01", status: "completed", action: { type: "search", query: "computer" } },
      ]
    : [item]
  const response = {
    object: "response",
    id: "resp_1",
    model: model.id,
    created_at: 1,
    status: "completed",
    output,
    usage: {
      input_tokens: 2,
      output_tokens: 1,
      total_tokens: 3,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  }
  const frames = [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    ...output.flatMap((item, output_index) => [
      { type: "response.output_item.added", output_index, item: { ...item, status: "in_progress", actions: [] } },
      { type: "response.output_item.done", output_index, item },
    ]),
    { type: "response.completed", response },
  ]
  let body: Record<string, unknown> = {}
  const sdk = createOpenAI({
    apiKey: "fixture",
    fetch: Object.assign(
      async (_: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        body = JSON.parse(normalizeOpenAIReplayBody(String(init?.body), model.providerID))
        return new Response(frames.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""), {
          headers: { "content-type": "text/event-stream" },
        })
      },
      { preconnect: fetch.preconnect },
    ),
  })
  const stream = streamText({
    model: ProviderLLM.wrapModel(sdk.responses(model.id), model),
    messages,
    tools,
    prepareStep,
    providerOptions: { openai: { store: false } },
    maxRetries: 0,
    onError() {},
  })
  return { stream, body: () => body }
}

export async function computerStream(
  messages: ModelMessage[],
  actions: unknown[],
  tools: ToolSet = { computer_act: computerDeclaration() },
) {
  const { stream, body } = startComputerStream(messages, actions, tools)
  const calls: TypedToolCall<ToolSet>[] = []
  for await (const event of stream.fullStream) {
    if (event.type === "error") throw event.error
    if (event.type === "tool-call") calls.push(event)
  }
  return { body: body(), calls }
}
