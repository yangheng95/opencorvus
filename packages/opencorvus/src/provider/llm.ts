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
                args.params.prompt = prompt.map(message => message.role !== "system" && typeof message.content === "string"
                  ? { ...message, content: [{ type: "text", text: message.content }] }
                  : message) as LanguageModelV4CallOptions["prompt"]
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
