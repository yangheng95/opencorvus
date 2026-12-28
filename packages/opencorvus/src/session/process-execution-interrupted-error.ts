import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export const ProcessExecutionInterruptedPhase = z.enum(["provider_stream", "post_provider_finalization"])
export type ProcessExecutionInterruptedPhase = z.infer<typeof ProcessExecutionInterruptedPhase>

export const ProcessExecutionInterruptedError = NamedError.create(
  "ProcessExecutionInterruptedError",
  z
    .object({
      message: z.string().min(1),
      phase: ProcessExecutionInterruptedPhase.optional(),
    })
    .strict(),
)
