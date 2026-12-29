import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

export const ConfigCandidateValidationError = NamedError.create(
  "ConfigCandidateValidationError",
  z.object({ message: z.string() }),
)

export const PluginInitializationUnavailableError = NamedError.create(
  "PluginInitializationUnavailableError",
  z.object({
    message: z.string(),
    code: z.enum(["PLUGIN_HOOK_TIMEOUT", "PLUGIN_HOOK_CANCELLED"]).optional(),
  }),
)
