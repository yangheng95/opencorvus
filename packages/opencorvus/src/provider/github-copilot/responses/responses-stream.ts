import {
  type JSONValue,
  type LanguageModelV3CallOptions,
  type LanguageModelV3StreamPart,
  type SharedV3ProviderMetadata,
  type SharedV3Warning,
} from "@ai-sdk/provider"
import { generateId, type ParseResult } from "@ai-sdk/provider-utils"
import { z } from "zod/v4"
import type { OpenAIConfig } from "./openai-config"
import { codeInterpreterInputSchema, codeInterpreterOutputSchema } from "./tool/code-interpreter"
import { fileSearchOutputSchema } from "./tool/file-search"
import { imageGenerationOutputSchema } from "./tool/image-generation"
import { mapOpenAIResponseFinishReason } from "./map-openai-responses-finish-reason"
import { localShellInputSchema } from "./tool/local-shell"
import {
  LOGPROBS_SCHEMA,
  openaiResponsesChunkSchema,
  isResponseOutputItemAddedChunk,
  isResponseOutputItemAddedReasoningChunk,
  isResponseOutputItemDoneChunk,
  isResponseOutputItemDoneReasoningChunk,
  isResponseFunctionCallArgumentsDeltaChunk,
  isResponseImageGenerationCallPartialImageChunk,
  isResponseCodeInterpreterCallCodeDeltaChunk,
  isResponseCodeInterpreterCallCodeDoneChunk,
  isResponseCreatedChunk,
  isTextDeltaChunk,
  isResponseReasoningSummaryPartAddedChunk,
  isResponseReasoningSummaryTextDeltaChunk,
  isResponseFinishedChunk,
  isResponseAnnotationAddedChunk,
  isErrorChunk,
} from "./responses-events"

// Upstream source: anomalyco/opencode packages/core/src/github-copilot/responses/openai-responses-language-model.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.
import { incompleteStream, streamFailure } from "../openai-compatible-error"

export function responsesStream(
  config: OpenAIConfig,
  options: LanguageModelV3CallOptions,
  warnings: SharedV3Warning[],
  webSearchToolName?: string,
) {
  let completed = false
  let finishReason: {
    unified: ReturnType<typeof mapOpenAIResponseFinishReason>
    raw: string | undefined
  } = {
    unified: "other",
    raw: undefined,
  }
  const usage: {
    inputTokens: number | undefined
    outputTokens: number | undefined
    totalTokens: number | undefined
    reasoningTokens: number | undefined
    cachedInputTokens: number | undefined
  } = {
    inputTokens: undefined,
    outputTokens: undefined,
    totalTokens: undefined,
    reasoningTokens: undefined,
    cachedInputTokens: undefined,
  }
  const logprobs: Array<z.infer<typeof LOGPROBS_SCHEMA>> = []
  let responseId: string | null = null
  const ongoingToolCalls: Record<
    number,
    | {
        toolName: string
        toolCallId: string
        codeInterpreter?: {
          containerId: string
        }
      }
    | undefined
  > = {}

  // flag that checks if there have been client-side tool calls (not executed by openai)
  let hasFunctionCall = false

  // Track reasoning by output_index instead of item_id
  // GitHub Copilot rotates encrypted item IDs on every event
  const activeReasoning: Record<
    number,
    {
      canonicalId: string // the item.id from output_item.added
      encryptedContent?: string | null
      summaryParts: number[]
    }
  > = {}

  // Track current active reasoning output_index for correlating summary events
  let currentReasoningOutputIndex: number | null = null

  // Track a stable text part id for the current assistant message.
  // Copilot may change item_id across text deltas; normalize to one id.
  let currentTextId: string | null = null

  let serviceTier: string | undefined

  return new TransformStream<ParseResult<z.infer<typeof openaiResponsesChunkSchema>>, LanguageModelV3StreamPart>({
    start(controller) {
      controller.enqueue({ type: "stream-start", warnings })
    },

    transform(chunk, controller) {
      if (completed || finishReason.unified === "error") return
      if (options.includeRawChunks) {
        controller.enqueue({ type: "raw", rawValue: chunk.rawValue })
      }

      // handle failed chunk parsing / validation:
      if (!chunk.success) {
        finishReason = {
          unified: "error",
          raw: undefined,
        }
        controller.enqueue({ type: "error", error: chunk.error })
        return
      }

      const value = chunk.value

      if (isResponseOutputItemAddedChunk(value)) {
        if (value.item.type === "function_call") {
          ongoingToolCalls[value.output_index] = {
            toolName: value.item.name,
            toolCallId: value.item.call_id,
          }

          controller.enqueue({
            type: "tool-input-start",
            id: value.item.call_id,
            toolName: value.item.name,
          })
        } else if (value.item.type === "web_search_call") {
          ongoingToolCalls[value.output_index] = {
            toolName: webSearchToolName ?? "web_search",
            toolCallId: value.item.id,
          }

          controller.enqueue({
            type: "tool-input-start",
            id: value.item.id,
            toolName: webSearchToolName ?? "web_search",
          })
        } else if (value.item.type === "computer_call") {
          ongoingToolCalls[value.output_index] = {
            toolName: "computer_use",
            toolCallId: value.item.id,
          }

          controller.enqueue({
            type: "tool-input-start",
            id: value.item.id,
            toolName: "computer_use",
          })
        } else if (value.item.type === "code_interpreter_call") {
          ongoingToolCalls[value.output_index] = {
            toolName: "code_interpreter",
            toolCallId: value.item.id,
            codeInterpreter: {
              containerId: value.item.container_id,
            },
          }

          controller.enqueue({
            type: "tool-input-start",
            id: value.item.id,
            toolName: "code_interpreter",
          })

          controller.enqueue({
            type: "tool-input-delta",
            id: value.item.id,
            delta: `{"containerId":"${value.item.container_id}","code":"`,
          })
        } else if (value.item.type === "file_search_call") {
          controller.enqueue({
            type: "tool-call",
            toolCallId: value.item.id,
            toolName: "file_search",
            input: "{}",
            providerExecuted: true,
          })
        } else if (value.item.type === "image_generation_call") {
          controller.enqueue({
            type: "tool-call",
            toolCallId: value.item.id,
            toolName: "image_generation",
            input: "{}",
            providerExecuted: true,
          })
        } else if (value.item.type === "message") {
          // Start a stable text part for this assistant message
          currentTextId = value.item.id
          controller.enqueue({
            type: "text-start",
            id: value.item.id,
            providerMetadata: {
              openai: {
                itemId: value.item.id,
              },
            },
          })
        } else if (isResponseOutputItemAddedReasoningChunk(value)) {
          activeReasoning[value.output_index] = {
            canonicalId: value.item.id,
            encryptedContent: value.item.encrypted_content,
            summaryParts: [0],
          }
          currentReasoningOutputIndex = value.output_index

          controller.enqueue({
            type: "reasoning-start",
            id: `${value.item.id}:0`,
            providerMetadata: {
              openai: {
                itemId: value.item.id,
                reasoningEncryptedContent: value.item.encrypted_content ?? null,
              },
            },
          })
        }
      } else if (isResponseOutputItemDoneChunk(value)) {
        if (value.item.type === "function_call") {
          ongoingToolCalls[value.output_index] = undefined
          hasFunctionCall = true

          controller.enqueue({
            type: "tool-input-end",
            id: value.item.call_id,
          })

          controller.enqueue({
            type: "tool-call",
            toolCallId: value.item.call_id,
            toolName: value.item.name,
            input: value.item.arguments,
            providerMetadata: {
              openai: {
                itemId: value.item.id,
              },
            },
          })
        } else if (value.item.type === "web_search_call") {
          ongoingToolCalls[value.output_index] = undefined

          controller.enqueue({
            type: "tool-input-end",
            id: value.item.id,
          })

          controller.enqueue({
            type: "tool-call",
            toolCallId: value.item.id,
            toolName: "web_search",
            input: JSON.stringify({ action: value.item.action }),
            providerExecuted: true,
          })

          controller.enqueue({
            type: "tool-result",
            toolCallId: value.item.id,
            toolName: "web_search",
            result: { status: value.item.status },
          })
        } else if (value.item.type === "computer_call") {
          ongoingToolCalls[value.output_index] = undefined

          controller.enqueue({
            type: "tool-input-end",
            id: value.item.id,
          })

          controller.enqueue({
            type: "tool-call",
            toolCallId: value.item.id,
            toolName: "computer_use",
            input: "",
            providerExecuted: true,
          })

          controller.enqueue({
            type: "tool-result",
            toolCallId: value.item.id,
            toolName: "computer_use",
            result: {
              type: "computer_use_tool_result",
              status: value.item.status || "completed",
            },
          })
        } else if (value.item.type === "file_search_call") {
          ongoingToolCalls[value.output_index] = undefined

          controller.enqueue({
            type: "tool-result",
            toolCallId: value.item.id,
            toolName: "file_search",
            result: {
              queries: value.item.queries,
              results:
                value.item.results?.map((result) => ({
                  attributes: result.attributes as Record<string, JSONValue>,
                  fileId: result.file_id,
                  filename: result.filename,
                  score: result.score,
                  text: result.text,
                })) ?? null,
            } satisfies z.infer<typeof fileSearchOutputSchema>,
          })
        } else if (value.item.type === "code_interpreter_call") {
          ongoingToolCalls[value.output_index] = undefined

          controller.enqueue({
            type: "tool-result",
            toolCallId: value.item.id,
            toolName: "code_interpreter",
            result: {
              outputs: value.item.outputs,
            } satisfies z.infer<typeof codeInterpreterOutputSchema>,
          })
        } else if (value.item.type === "image_generation_call") {
          controller.enqueue({
            type: "tool-result",
            toolCallId: value.item.id,
            toolName: "image_generation",
            result: {
              result: value.item.result,
            } satisfies z.infer<typeof imageGenerationOutputSchema>,
          })
        } else if (value.item.type === "local_shell_call") {
          ongoingToolCalls[value.output_index] = undefined

          controller.enqueue({
            type: "tool-call",
            toolCallId: value.item.call_id,
            toolName: "local_shell",
            input: JSON.stringify({
              action: {
                type: "exec",
                command: value.item.action.command,
                timeoutMs: value.item.action.timeout_ms,
                user: value.item.action.user,
                workingDirectory: value.item.action.working_directory,
                env: value.item.action.env,
              },
            } satisfies z.infer<typeof localShellInputSchema>),
            providerMetadata: {
              openai: { itemId: value.item.id },
            },
          })
        } else if (value.item.type === "message") {
          if (currentTextId) {
            controller.enqueue({
              type: "text-end",
              id: currentTextId,
            })
            currentTextId = null
          }
        } else if (isResponseOutputItemDoneReasoningChunk(value)) {
          const activeReasoningPart = activeReasoning[value.output_index]
          if (activeReasoningPart) {
            for (const summaryIndex of activeReasoningPart.summaryParts) {
              controller.enqueue({
                type: "reasoning-end",
                id: `${activeReasoningPart.canonicalId}:${summaryIndex}`,
                providerMetadata: {
                  openai: {
                    itemId: activeReasoningPart.canonicalId,
                    reasoningEncryptedContent: value.item.encrypted_content ?? null,
                  },
                },
              })
            }
            delete activeReasoning[value.output_index]
            if (currentReasoningOutputIndex === value.output_index) {
              currentReasoningOutputIndex = null
            }
          }
        }
      } else if (isResponseFunctionCallArgumentsDeltaChunk(value)) {
        const toolCall = ongoingToolCalls[value.output_index]

        if (toolCall != null) {
          controller.enqueue({
            type: "tool-input-delta",
            id: toolCall.toolCallId,
            delta: value.delta,
          })
        }
      } else if (isResponseImageGenerationCallPartialImageChunk(value)) {
        controller.enqueue({
          type: "tool-result",
          toolCallId: value.item_id,
          toolName: "image_generation",
          result: {
            result: value.partial_image_b64,
          } satisfies z.infer<typeof imageGenerationOutputSchema>,
        })
      } else if (isResponseCodeInterpreterCallCodeDeltaChunk(value)) {
        const toolCall = ongoingToolCalls[value.output_index]

        if (toolCall != null) {
          controller.enqueue({
            type: "tool-input-delta",
            id: toolCall.toolCallId,
            // The delta is code, which is embedding in a JSON string.
            // To escape it, we use JSON.stringify and slice to remove the outer quotes.
            delta: JSON.stringify(value.delta).slice(1, -1),
          })
        }
      } else if (isResponseCodeInterpreterCallCodeDoneChunk(value)) {
        const toolCall = ongoingToolCalls[value.output_index]

        if (toolCall != null) {
          controller.enqueue({
            type: "tool-input-delta",
            id: toolCall.toolCallId,
            delta: '"}',
          })

          controller.enqueue({
            type: "tool-input-end",
            id: toolCall.toolCallId,
          })

          // immediately send the tool call after the input end:
          controller.enqueue({
            type: "tool-call",
            toolCallId: toolCall.toolCallId,
            toolName: "code_interpreter",
            input: JSON.stringify({
              code: value.code,
              containerId: toolCall.codeInterpreter!.containerId,
            } satisfies z.infer<typeof codeInterpreterInputSchema>),
            providerExecuted: true,
          })
        }
      } else if (isResponseCreatedChunk(value)) {
        responseId = value.response.id
        controller.enqueue({
          type: "response-metadata",
          id: value.response.id,
          timestamp: new Date(value.response.created_at * 1000),
          modelId: value.response.model,
        })
      } else if (isTextDeltaChunk(value)) {
        // Ensure a text-start exists, and normalize deltas to a stable id
        if (!currentTextId) {
          currentTextId = value.item_id
          controller.enqueue({
            type: "text-start",
            id: currentTextId,
            providerMetadata: {
              openai: { itemId: value.item_id },
            },
          })
        }

        controller.enqueue({
          type: "text-delta",
          id: currentTextId,
          delta: value.delta,
        })

        if (options.providerOptions?.openai?.logprobs && value.logprobs) {
          logprobs.push(value.logprobs)
        }
      } else if (isResponseReasoningSummaryPartAddedChunk(value)) {
        const activeItem = currentReasoningOutputIndex !== null ? activeReasoning[currentReasoningOutputIndex] : null

        // the first reasoning start is pushed in isResponseOutputItemAddedReasoningChunk.
        if (activeItem && value.summary_index > 0) {
          activeItem.summaryParts.push(value.summary_index)

          controller.enqueue({
            type: "reasoning-start",
            id: `${activeItem.canonicalId}:${value.summary_index}`,
            providerMetadata: {
              openai: {
                itemId: activeItem.canonicalId,
                reasoningEncryptedContent: activeItem.encryptedContent ?? null,
              },
            },
          })
        }
      } else if (isResponseReasoningSummaryTextDeltaChunk(value)) {
        const activeItem = currentReasoningOutputIndex !== null ? activeReasoning[currentReasoningOutputIndex] : null

        if (activeItem) {
          controller.enqueue({
            type: "reasoning-delta",
            id: `${activeItem.canonicalId}:${value.summary_index}`,
            delta: value.delta,
            providerMetadata: {
              openai: {
                itemId: activeItem.canonicalId,
              },
            },
          })
        }
      } else if (isResponseFinishedChunk(value)) {
        completed = true
        finishReason = {
          unified: mapOpenAIResponseFinishReason({
            finishReason: value.response.incomplete_details?.reason,
            hasFunctionCall,
          }),
          raw: value.response.incomplete_details?.reason ?? undefined,
        }
        usage.inputTokens = value.response.usage.input_tokens
        usage.outputTokens = value.response.usage.output_tokens
        usage.totalTokens = value.response.usage.input_tokens + value.response.usage.output_tokens
        usage.reasoningTokens = value.response.usage.output_tokens_details?.reasoning_tokens ?? undefined
        usage.cachedInputTokens = value.response.usage.input_tokens_details?.cached_tokens ?? undefined
        if (typeof value.response.service_tier === "string") {
          serviceTier = value.response.service_tier
        }
      } else if (isResponseAnnotationAddedChunk(value)) {
        if (value.annotation.type === "url_citation") {
          controller.enqueue({
            type: "source",
            sourceType: "url",
            id: config.generateId?.() ?? generateId(),
            url: value.annotation.url,
            title: value.annotation.title,
          })
        } else if (value.annotation.type === "file_citation") {
          controller.enqueue({
            type: "source",
            sourceType: "document",
            id: config.generateId?.() ?? generateId(),
            mediaType: "text/plain",
            title: value.annotation.quote ?? value.annotation.filename ?? "Document",
            filename: value.annotation.filename ?? value.annotation.file_id,
          })
        }
      } else if (isErrorChunk(value)) {
        finishReason = { unified: "error", raw: value.error.code?.toString() }
        controller.enqueue(streamFailure(value.error))
      }
    },

    flush(controller) {
      if (!completed && finishReason.unified !== "error") {
        finishReason = { unified: "error", raw: "incomplete_stream" }
        controller.enqueue(incompleteStream())
      }
      // Close any dangling text part
      if (currentTextId) {
        controller.enqueue({ type: "text-end", id: currentTextId })
        currentTextId = null
      }

      const providerMetadata: SharedV3ProviderMetadata = {
        openai: {
          responseId,
        },
      }

      if (logprobs.length > 0) {
        providerMetadata.openai.logprobs = logprobs
      }

      if (serviceTier !== undefined) {
        providerMetadata.openai.serviceTier = serviceTier
      }

      controller.enqueue({
        type: "finish",
        finishReason,
        usage: {
          inputTokens: {
            total: usage.inputTokens,
            noCache:
              usage.inputTokens != null && usage.cachedInputTokens != null
                ? usage.inputTokens - usage.cachedInputTokens
                : undefined,
            cacheRead: usage.cachedInputTokens,
            cacheWrite: undefined,
          },
          outputTokens: {
            total: usage.outputTokens,
            text: undefined,
            reasoning: usage.reasoningTokens,
          },
          raw: {
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            total_tokens: usage.totalTokens,
          },
        },
        providerMetadata,
      })
    },
  })
}
