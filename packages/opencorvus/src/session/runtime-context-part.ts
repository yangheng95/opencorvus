import {
  RUNTIME_CONTEXT_METADATA_KEY,
  RuntimeContextMetadataSchema,
} from "@opencorvus-ai/transport-protocol"
import z from "zod"

export const EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY = "ephemeral_handles_context" as const

export const EphemeralHandlesContextMetadataSchema = z
  .object({
    version: z.literal(1),
    snapshot: z.string().min(1),
  })
  .strict()

/**
 * True only for host-generated, append-only runtime context TextParts
 * (`calendar`, `project_memory`, `skills_catalog`, `continued_user_input`, or
 * `ephemeral_handles_context`) persisted onto `role: "user"` Messages by
 * `Session.persistMessageBundleRows` or `Session.beginAssistantReplyWithCommit`.
 *
 * Exact-identity validators for control and authority user Messages share this
 * single predicate so legitimate runtime-context updates (such as a midnight
 * calendar rollover) never trigger false identity conflicts while any
 * non-context or malformed Part still fails strict validation.
 */
export function isHostRuntimeContextPart(part: unknown): boolean {
  if (!part || typeof part !== "object" || Array.isArray(part)) return false
  const record = part as Record<string, unknown>
  if (
    record.type !== "text" ||
    record.kind !== "context" ||
    record.source !== "system" ||
    record.ignored === true ||
    record.synthetic === true ||
    typeof record.text !== "string" ||
    record.text.length === 0
  ) {
    return false
  }
  const metadata = record.metadata
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false
  const keys = Object.keys(metadata as Record<string, unknown>)
  if (keys.length !== 1) return false
  const key = keys[0]
  const value = (metadata as Record<string, unknown>)[key!]
  if (key === RUNTIME_CONTEXT_METADATA_KEY) {
    return RuntimeContextMetadataSchema.safeParse(value).success
  }
  if (key === EPHEMERAL_HANDLES_CONTEXT_METADATA_KEY) {
    return EphemeralHandlesContextMetadataSchema.safeParse(value).success
  }
  return false
}
