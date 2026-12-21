// Upstream source: anomalyco/opencode packages/core/src/github-copilot/openai-compatible-error.ts @ 8e2d422ffe56f3b2eb52e3f7195a2f9722a9fc46.
import { z, type ZodType } from "zod/v4"

export const openaiCompatibleErrorDataSchema = z.object({
  error: z.object({
    message: z.string(),

    // The additional information below is handled loosely to support
    // OpenAI-compatible providers that have slightly different error
    // responses:
    type: z.string().nullish(),
    param: z.unknown().nullish(),
    code: z.union([z.string(), z.number()]).nullish(),
  }),
})

export const flatStreamError = z
  .object({
    type: z.literal("error"),
    code: z.union([z.string(), z.number()]).nullish(),
    message: z.string(),
    param: z.unknown().optional(),
  })
  .transform(({ type, ...error }) => ({ type, error }))

export type OpenAICompatibleErrorData = z.infer<typeof openaiCompatibleErrorDataSchema>

export type ProviderErrorStructure<T> = {
  errorSchema: ZodType<T>
  errorToMessage: (error: T) => string
  isRetryable?: (response: Response, error?: T) => boolean
}

export const defaultOpenAICompatibleErrorStructure: ProviderErrorStructure<OpenAICompatibleErrorData> = {
  errorSchema: openaiCompatibleErrorDataSchema,
  errorToMessage: (data) => data.error.message,
}

/** Both Copilot protocols emit the envelope consumed by decodeProviderStreamError. */
export function streamFailure(error: OpenAICompatibleErrorData["error"], toolCallId?: string) {
  return {
    type: "error" as const,
    error: {
      type: "error",
      error: { ...error, code: error.code == null ? undefined : String(error.code), toolCallId },
    },
  }
}

export function incompleteStream(toolCallId?: string) {
  return streamFailure(
    {
      code: "incomplete_stream",
      type: "provider_stream_error",
      message: toolCallId
        ? "Copilot stream ended with incomplete tool arguments"
        : "Copilot stream ended before completion",
    },
    toolCallId,
  )
}
