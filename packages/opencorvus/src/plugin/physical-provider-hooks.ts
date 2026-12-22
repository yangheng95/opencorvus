import type { Hooks } from "@opencorvus-ai/plugin"

export type ChatParamsOutput = Parameters<Required<Hooks>["chat.params"]>[1]
type ChatHeadersOutput = Parameters<Required<Hooks>["chat.headers"]>[1]
type ChatMessageInput = Parameters<Required<Hooks>["chat.params"]>[0]

type PhysicalProviderRequest = Omit<ChatMessageInput, "message"> & {
  requestID: string
  affinity?: string
  message?: ChatMessageInput["message"]
}

export type PhysicalProviderHooks = {
  "provider.chat.params"?: (input: PhysicalProviderRequest, output: ChatParamsOutput) => Promise<void>
  "provider.chat.headers"?: (input: PhysicalProviderRequest, output: ChatHeadersOutput) => Promise<void>
}
