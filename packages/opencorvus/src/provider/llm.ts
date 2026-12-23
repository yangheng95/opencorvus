import { StreamProviderError, wrapLanguageModel } from "ai"
import type {
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from "@ai-sdk/provider"
import { Provider } from "./provider"
import { ProviderTransform } from "./transform"
import { applyVendorHeaders } from "./vendor-headers"
import { COMPUTER_TOOL, isComputerDeclaration } from "./computer-tool"

export namespace ProviderLLM {
  const modelMetadata = new WeakMap<object, Provider.Model>()

  function retainModelMetadata<T>(language: T, model: Provider.Model): T {
    if ((typeof language === "object" && language !== null) || typeof language === "function") {
      modelMetadata.set(language as object, model)
    }
    return language
  }

  /** Resolve the immutable request-time pricing/model identity for a wrapped language model. */
  export function model(language: unknown): Provider.Model | undefined {
    if ((typeof language !== "object" || language === null) && typeof language !== "function") return undefined
    return modelMetadata.get(language as object)
  }

  /**
   * Wrap a LanguageModelV4 with the message-transform middleware that
   * normalizes messages for the target provider (Anthropic empty-content
   * filtering, unsupported modality removal, cache markers, etc.).
   */
  export function wrapModel(
    language: Awaited<ReturnType<typeof Provider.getLanguage>>,
    model: Provider.Model,
  ) {
    if (typeof language === "string") return retainModelMetadata(language, model)
    return retainModelMetadata(
      wrapLanguageModel({
        model: language,
        middleware: [
          {
            specificationVersion: "v4",
            async transformParams(args) {
              if (args.type === "stream") {
                const prompt = await ProviderTransform.message(args.params.prompt, model, args.params.abortSignal)
                // The physical model accepts only part arrays for non-system roles.
                const normalized = prompt.map(message => message.role !== "system" && typeof message.content === "string"
                  ? { ...message, content: [{ type: "text", text: message.content }] }
                  : message) as LanguageModelV4CallOptions["prompt"]
                args.params.prompt =
                  model.api.protocol === "bedrock-converse" && args.params.toolChoice?.type === "none"
                    ? projectBedrockDisabledToolHistory(normalized)
                    : normalized
              }
              return args.params
            },
            async wrapStream({ doStream, params }) {
              const result = await doStream()
              return {
                ...result,
                stream: normalizeLocalToolCallStream(result.stream, params),
              }
            },
          },
        ],
      }),
      model,
    )
  }

  const BEDROCK_PROJECTED_TOOL_PART_MAX_CHARS = 128_000

  function boundProjectedText(text: string): string {
    if (text.length <= BEDROCK_PROJECTED_TOOL_PART_MAX_CHARS) return text
    return `${text.slice(0, BEDROCK_PROJECTED_TOOL_PART_MAX_CHARS)}\n[truncated]`
  }

  function serializeToolPayload(value: unknown): string {
    if (typeof value === "string") return boundProjectedText(value)
    try {
      return boundProjectedText(JSON.stringify(value) ?? "")
    } catch {
      return boundProjectedText(String(value))
    }
  }

  function projectBedrockToolResultParts(
    part: Extract<
      Extract<LanguageModelV4CallOptions["prompt"][number], { role: "tool" }>["content"][number],
      { type: "tool-result" }
    >,
  ): Extract<LanguageModelV4CallOptions["prompt"][number], { role: "user" }>["content"] {
    type UserPart = Extract<LanguageModelV4CallOptions["prompt"][number], { role: "user" }>["content"][number]
    const header = `[Tool Result: ${part.toolName} (${part.toolCallId})]`
    const output = part.output
    if (output.type === "text" || output.type === "error-text") {
      const prefix = output.type === "error-text" ? `${header} (error)` : header
      return [{ type: "text", text: `${prefix}\n${boundProjectedText(output.value)}` }]
    }
    if (output.type === "json" || output.type === "error-json") {
      const prefix = output.type === "error-json" ? `${header} (error)` : header
      return [{ type: "text", text: `${prefix}\n${serializeToolPayload(output.value)}` }]
    }
    if (output.type === "execution-denied") {
      return [{ type: "text", text: `${header}\nExecution denied: ${boundProjectedText(output.reason ?? "denied")}` }]
    }
    if (output.type === "content") {
      const parts: UserPart[] = []
      const textLines: string[] = [header]
      for (const item of output.value) {
        if (item.type === "text") {
          textLines.push(boundProjectedText(item.text))
          continue
        }
        if (textLines.length > 0) {
          parts.push({ type: "text", text: textLines.join("\n") })
          textLines.length = 0
        }
        if (item.type === "file") {
          parts.push({
            type: "file",
            data: item.data,
            mediaType: item.mediaType,
            ...(item.filename ? { filename: item.filename } : {}),
          })
        } else {
          parts.push({ type: "text", text: serializeToolPayload(item) })
        }
      }
      if (textLines.length > 0) {
        parts.push({ type: "text", text: textLines.join("\n") })
      }
      return parts.length > 0 ? parts : [{ type: "text", text: header }]
    }
    return [{ type: "text", text: header }]
  }

  /**
   * `@ai-sdk/amazon-bedrock` clears `toolConfig` and strips `tool-call` / `tool-result`
   * blocks when `toolChoice.type === "none"`. Project historical tool turns into
   * bounded text/file transcript parts so final synthesis and same-prefix compaction
   * retain tool execution evidence without requiring tool definitions on the wire.
   */
  function projectBedrockDisabledToolHistory(
    prompt: LanguageModelV4CallOptions["prompt"],
  ): LanguageModelV4CallOptions["prompt"] {
    const hasToolHistory = prompt.some(
      (msg) =>
        msg.role === "tool" ||
        (msg.role === "assistant" &&
          msg.content.some((part) => part.type === "tool-call" || part.type === "tool-result")),
    )
    if (!hasToolHistory) return prompt

    const projected: LanguageModelV4CallOptions["prompt"] = []
    for (const msg of prompt) {
      if (msg.role === "assistant") {
        const nextContent = msg.content.flatMap((part) => {
          if (part.type === "tool-call") {
            return [
              {
                type: "text" as const,
                text: `[Tool Call: ${part.toolName} (${part.toolCallId})]\n${serializeToolPayload(part.input)}`,
              },
            ]
          }
          if (part.type === "tool-result") {
            const textOnly = projectBedrockToolResultParts(part)
              .filter((item): item is Extract<typeof item, { type: "text" }> => item.type === "text")
              .map((item) => item.text)
              .join("\n")
            return [{ type: "text" as const, text: textOnly || `[Tool Result: ${part.toolName} (${part.toolCallId})]` }]
          }
          return [part]
        })
        projected.push({ ...msg, content: nextContent })
        continue
      }

      if (msg.role === "tool") {
        const userParts = msg.content.flatMap((part) => {
          if (part.type === "tool-result") return projectBedrockToolResultParts(part)
          return [
            {
              type: "text" as const,
              text: `[Tool Approval: ${part.approvalId} -> ${part.approved ? "approved" : "denied"}${part.reason ? ` (${part.reason})` : ""}]`,
            },
          ]
        })
        if (userParts.length === 0) continue
        const previous = projected.at(-1)
        if (previous?.role === "user") {
          projected[projected.length - 1] = {
            ...previous,
            content: [...previous.content, ...userParts],
            ...(msg.providerOptions || previous.providerOptions
              ? { providerOptions: { ...previous.providerOptions, ...msg.providerOptions } }
              : {}),
          }
        } else {
          projected.push({
            role: "user",
            content: userParts,
            ...(msg.providerOptions ? { providerOptions: msg.providerOptions } : {}),
          })
        }
        continue
      }

      if (msg.role === "user") {
        const previous = projected.at(-1)
        if (previous?.role === "user") {
          projected[projected.length - 1] = {
            ...previous,
            content: [...previous.content, ...msg.content],
            ...(msg.providerOptions || previous.providerOptions
              ? { providerOptions: { ...previous.providerOptions, ...msg.providerOptions } }
              : {}),
          }
          continue
        }
      }

      projected.push(msg)
    }
    return projected
  }

  function normalizeLocalToolCallStream(
    stream: LanguageModelV4StreamResult["stream"],
    params: LanguageModelV4CallOptions,
  ): LanguageModelV4StreamResult["stream"] {
    // A final synthesis can retain the tool definitions for prefix caching.
    // Check the effective choice before the SDK parses or repairs a call.
    const toolsDisabled = params.toolChoice?.type === "none"
    const localTools = new Set<string>()
    if (!toolsDisabled) {
      for (const tool of params.tools ?? []) {
        if (tool.type === "function" || (tool.name === COMPUTER_TOOL && isComputerDeclaration(tool))) localTools.add(tool.name)
      }
    }
    if (!toolsDisabled && localTools.size === 0) return stream
    return stream.pipeThrough(
      new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        transform(chunk, controller) {
          if (toolsDisabled && isToolResponse(chunk)) {
            throw new StreamProviderError({
              type: "invalid_response_error",
              code: "tool_choice_violation",
              message: "The provider returned a tool response when tool use was disabled for this request.",
              isRetryable: false,
            })
          }
          controller.enqueue(normalizeLocalToolCallPart(chunk, localTools))
        },
      }),
    )
  }

  function isToolResponse(chunk: LanguageModelV4StreamPart): boolean {
    switch (chunk.type) {
      case "tool-input-start":
      case "tool-input-delta":
      case "tool-input-end":
      case "tool-call":
      case "tool-result":
      case "tool-approval-request":
        return true
      case "finish":
        return chunk.finishReason.unified === "tool-calls"
      default:
        return false
    }
  }

  function normalizeLocalToolCallPart(
    part: LanguageModelV4StreamPart,
    localTools: Set<string>,
  ): LanguageModelV4StreamPart {
    if (part.type !== "tool-call" && part.type !== "tool-input-start") return part
    if (!localTools.has(part.toolName)) return part
    if (part.providerExecuted !== true) return part
    const { providerExecuted: _providerExecuted, ...normalized } = part
    return normalized
  }

  /**
   * Compute default request headers for a model.
   * Does NOT include opencorvus project/session headers — those are session-specific.
   *
   * @param stickyKey optional stable identifier reserved for provider header rules.
   */
  export function baseHeaders(model: Provider.Model, stickyKey?: string): Record<string, string> {
    const headers: Record<string, string> = {}
    applyVendorHeaders(headers, model, stickyKey)
    return headers
  }
}
