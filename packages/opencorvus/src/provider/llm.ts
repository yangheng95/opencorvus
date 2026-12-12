/**
 * Provider-side LLM helpers reused by `session/llm.ts`.
 *
 * As of Phase E of structured-output systemic fix record
 * this module no longer exposes its own `streamText` entry point. The earlier
 * `ProviderLLM.stream()` was a parallel agent-level stream wrapper that
 * carried its own `toolChoice` typedef (limited to the string forms
 * `auto / required / none`), creating a dual-source risk vs `LLM.stream`'s
 * widened `{ type: "tool", toolName: string }` form. The function had
 * already been migrated away from by every agent (task-agent, decompose,
 * architect, planner — all now route through `SessionPrompt.prompt` →
 * `SessionLoop` → `LLM.stream`), so it was dead code that could only drift
 * out of sync with the canonical session stream. Rule 2 (delete旧) +
 * rule 22 (no dual sources) → remove.
 *
 * What this module still owns:
 *
 *   - `wrapModel(language, model, options)` — wraps a `LanguageModelV4`
 *     with the message-transform middleware that normalises messages for
 *     the target provider (Anthropic empty-content filtering, modality
 *     pruning, cache markers, …). Used by `session/llm.ts:241`.
 *
 *   - `baseHeaders(model, stickyKey?)` — default request headers. Used by
 *     `session/llm.ts:170`.
 */
import { StreamProviderError, wrapLanguageModel } from "ai"
import type {
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from "@ai-sdk/provider"
import { Provider } from "./provider"
import { ProviderTransform } from "./transform"
import { applyVendorHeaders } from "./vendor-headers"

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
    options: Record<string, any>,
  ) {
    if (typeof language === "string") return retainModelMetadata(language, model)
    return retainModelMetadata(
      wrapLanguageModel({
        model: language,
        middleware: [
          {
            specificationVersion: "v4",
            async transformParams(args: any) {
              if (args.type === "stream") {
                args.params.prompt = await ProviderTransform.message(args.params.prompt, model, options)
              }
              return args.params
            },
            async wrapGenerate({ doGenerate, params }) {
              return normalizeGeneratedLocalToolCalls(await doGenerate(), params)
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

  function localFunctionToolNames(params: LanguageModelV4CallOptions): Set<string> {
    return new Set((params.tools ?? []).filter((tool) => tool.type === "function").map((tool) => tool.name))
  }

  function normalizeGeneratedLocalToolCalls(
    result: LanguageModelV4GenerateResult,
    params: LanguageModelV4CallOptions,
  ): LanguageModelV4GenerateResult {
    const localTools = localFunctionToolNames(params)
    if (localTools.size === 0) return result
    const content = result.content.map((part) => normalizeLocalToolCallPart(part, localTools))
    if (content.every((part, index) => part === result.content[index])) return result
    return { ...result, content }
  }

  function normalizeLocalToolCallStream(
    stream: LanguageModelV4StreamResult["stream"],
    params: LanguageModelV4CallOptions,
  ): LanguageModelV4StreamResult["stream"] {
    // A final synthesis can retain the tool definitions for prefix caching.
    // Check the effective choice before the SDK parses or repairs a call.
    const toolsDisabled = params.toolChoice?.type === "none"
    const localTools = localFunctionToolNames(params)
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

  function normalizeLocalToolCallPart<T extends LanguageModelV4Content | LanguageModelV4StreamPart>(
    part: T,
    localTools: Set<string>,
  ): T {
    if (part.type !== "tool-call" && part.type !== "tool-input-start") return part
    if (!localTools.has(part.toolName)) return part
    if (part.providerExecuted !== true) return part
    const { providerExecuted: _providerExecuted, ...normalized } = part
    return normalized as T
  }

  /**
   * Compute default request headers for a model.
   * Does NOT include opencorvus project/session headers — those are session-specific.
   *
   * @param stickyKey optional stable identifier reserved for provider header rules.
   */
  export function baseHeaders(model: Provider.Model, stickyKey?: string): Record<string, string> {
    const headers: Record<string, string> = { ...model.headers }
    applyVendorHeaders(headers, model, stickyKey)
    return headers
  }
}
