import { spyOn } from "bun:test"
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider"
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test"
import type { ProviderModel } from "../../src/provider/model-schema"

export const streamingModelMetadata = {
  id: "gpt-6.1-sol",
  providerID: "openai",
  api: { id: "gpt-6.1-sol", npm: "@ai-sdk/openai", protocol: "openai-responses", url: "https://api.openai.com/v1" },
  name: "Streaming contract model",
  capabilities: {
    temperature: false,
    reasoning: true,
    attachment: false,
    toolcall: true,
    interleaved: false,
    input: { text: true, audio: false, image: false, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
  },
  cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 100_000, output: 4_096 },
  status: "active",
  options: {},
  headers: {},
  release_date: "2026-10-27",
} satisfies ProviderModel

export function call(toolCallId: string, toolName: string, input: unknown) {
  return { type: "tool-call" as const, toolCallId, toolName, input: JSON.stringify(input) }
}

type Reply = string | (ReturnType<typeof call> | Extract<LanguageModelV4StreamPart, { type: "tool-input-start" | "tool-input-delta" }>)[]

// Feed raw model arguments through the installed SDK's schema validation and streaming pipeline.
export async function serveModel(model: ProviderModel, next: (step: number, names: string[]) => Reply | Promise<Reply>) {
  const { Provider } = await import("../../src/provider/provider")
  let step = 0
  const language = new MockLanguageModelV4({
    provider: model.providerID,
    modelId: model.id,
    async doStream({ tools }) {
      const result = await next(++step, tools?.map((item) => item.name) ?? [])
      const chunks: LanguageModelV4StreamPart[] = [{ type: "stream-start", warnings: [] }]
      if (typeof result === "string") {
        chunks.push(
          { type: "text-start", id: "done" },
          { type: "text-delta", id: "done", delta: result },
          { type: "text-end", id: "done" },
        )
      } else chunks.push(...result)
      const reason = typeof result === "string" ? "stop" : "tool-calls"
      chunks.push({
        type: "finish",
        finishReason: { unified: reason, raw: reason },
        usage: {
          inputTokens: { total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
      })
      return { stream: convertArrayToReadableStream(chunks) }
    },
  })
  const metadata = spyOn(Provider, "getModel").mockResolvedValue(model)
  const provider = spyOn(Provider, "getProvider").mockResolvedValue({
    id: model.providerID, name: model.name, source: "custom", env: [], options: {}, models: { [model.id]: model },
  })
  const client = spyOn(Provider, "getLanguage").mockResolvedValue(language)
  return {
    [Symbol.dispose]() {
      client.mockRestore()
      provider.mockRestore()
      metadata.mockRestore()
    },
  }
}

/** Keeps the installed SDK's prompt validation and stream processing real. */
export function streamingTextModel(chunks: string[]) {
  return new MockLanguageModelV4({
    doStream: {
      stream: convertArrayToReadableStream([
        { type: "text-start", id: "text-1" },
        ...chunks.map((delta) => ({ type: "text-delta" as const, id: "text-1", delta })),
        { type: "text-end", id: "text-1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
        },
      ]),
    },
  })
}
