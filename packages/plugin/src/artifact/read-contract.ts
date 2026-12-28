import { isWellFormedUnicode } from "@opencorvus-ai/util/text-decoding"
import { z } from "zod"
import { ArtifactSchemaLimits, ArtifactSHA256Schema } from "../artifact-producer.js"
import {
  ArtifactReadLocatorSchema,
  ArtifactLocatorReferenceSchema,
  ArtifactReadReferenceSchema,
  ArtifactSelectInputSchema,
  ArtifactSelectOutputSchema,
  ArtifactSelectionReferenceSchema,
} from "./locator.js"
import { TaskArtifactMediaTypeSchema } from "../task-artifact.js"

export const ArtifactReadMaxBytesSchema = z
  .number()
  .int()
  .min(1)
  .max(ArtifactSchemaLimits.maxReadBytes)
  .default(ArtifactSchemaLimits.defaultReadBytes)
  .describe(
    "Maximum text bytes in this exact-read chunk. Web resource transport preserves original encoding; model inline text uses UTF-8 code-point boundaries. Binary resources use one complete attachment and ignore text pagination.",
  )

const ArtifactReadDeliverySchema = z
  .enum(["inline", "materialized_file"])
  .default("inline")
  .describe(
    "inline returns a bounded text chunk or a complete binary attachment. materialized_file verifies the complete immutable bytes of a text or binary resource at byte_offset=0 and returns its local cache path for bounded inspection.",
  )

const ArtifactInlineReadFields = {
  locator: ArtifactReadLocatorSchema.describe(
    "Exact typed locator returned by Artifact search, including its immutable digest.",
  ),
  byte_offset: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe("Zero-based byte offset within the exact canonical payload or resource."),
  max_bytes: ArtifactReadMaxBytesSchema,
}

export const ArtifactInlineReadInputSchema = z.object(ArtifactInlineReadFields).strict()

function refineMaterializedOffset(value: { delivery: string; byte_offset: number }, context: z.RefinementCtx) {
  if (value.delivery === "materialized_file" && value.byte_offset !== 0) {
    context.addIssue({ code: "custom", path: ["byte_offset"], message: "materialized_file requires byte_offset=0" })
  }
}

export const ArtifactReadInputSchema = z
  .object({
    ...ArtifactInlineReadFields,
    delivery: ArtifactReadDeliverySchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.delivery !== "materialized_file") return
    if (value.locator.source !== "task_artifact_resource") {
      context.addIssue({
        code: "custom",
        path: ["delivery"],
        message: "materialized_file requires a task_artifact_resource locator",
      })
    }
    refineMaterializedOffset(value, context)
  })

export const ArtifactReadReferenceInputSchema = z
  .object({
    artifact_transport_version: z.literal(2),
    artifact_locator_ref: ArtifactLocatorReferenceSchema,
    byte_offset: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe("Zero-based byte offset within the exact locator identified by artifact_locator_ref."),
    max_bytes: ArtifactReadMaxBytesSchema,
    delivery: ArtifactReadDeliverySchema,
  })
  .strict()
  .superRefine(refineMaterializedOffset)

export const ArtifactReadBatchInputSchema = z
  .object({
    reads: z
      .array(ArtifactReadReferenceInputSchema)
      .min(1)
      .max(ArtifactSchemaLimits.batchItems)
      .superRefine(refineArtifactReadBatchItems)
      .describe(
        "Exact catalog references to read together. One aggregate byte budget is shared across items; use returned next_reads unchanged.",
      ),
  })
  .strict()

export function refineArtifactReadBatchItems(
  reads: readonly { artifact_locator_ref: string; byte_offset: number }[],
  context: z.RefinementCtx,
) {
  const seen = new Set<string>()
  for (const [index, read] of reads.entries()) {
    const key = `${read.artifact_locator_ref}:${read.byte_offset}`
    if (seen.has(key))
      context.addIssue({
        code: "custom",
        path: [index],
        message: "Each exact Artifact byte window must appear once per batch",
      })
    seen.add(key)
  }
}

/** Current immutable atomic facts can appear at the root or inside a visible batch result. */
export function artifactResultValues(value: unknown): unknown[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return []
  const results = (value as { results?: unknown }).results
  return [
    value,
    ...(Array.isArray(results)
      ? results.flatMap((entry) => {
          if (!entry || typeof entry !== "object") return []
          return artifactResultValues((entry as { value?: unknown }).value)
        })
      : []),
  ]
}

/** Traverse requests without interpreting Artifact payload content as a request. */
export function artifactRequestValues(value: unknown): unknown[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return []
  const record = value as { reads?: unknown; queries?: unknown }
  return [
    value,
    ...[record.reads, record.queries].flatMap((items) =>
      Array.isArray(items) ? items.flatMap(artifactRequestValues) : [],
    ),
  ]
}

export const ArtifactReadChunkSchema = z
  .object({
    locator: ArtifactReadLocatorSchema,
    media_type: TaskArtifactMediaTypeSchema,
    byte_start: z.number().int().nonnegative(),
    byte_end: z.number().int().nonnegative(),
    next_offset: z.number().int().nonnegative().nullable(),
    total_bytes: z.number().int().nonnegative(),
    complete: z.boolean(),
    sha256: ArtifactSHA256Schema,
    text: z.string()
      .refine(isWellFormedUnicode, { message: "Invalid text encoding", abort: true })
      .refine((value) => new TextEncoder().encode(value).byteLength <= ArtifactSchemaLimits.maxReadBytes, {
        message: `Artifact text exceeds ${ArtifactSchemaLimits.maxReadBytes} UTF-8 bytes`,
      })
      .optional(),
    materialized_path: z.string().min(1).optional(),
    attachment: z.boolean(),
  })
  .strict()

export const ArtifactReadReferenceChunkSchema = ArtifactReadChunkSchema.extend({
  artifact_transport_version: z.literal(2),
  artifact_locator_ref: ArtifactLocatorReferenceSchema,
  artifact_read_ref: ArtifactReadReferenceSchema,
})

export const ArtifactSelectReferenceInputSchema = z
  .object({
    artifact_transport_version: z.literal(2),
    artifact_read_ref: ArtifactReadReferenceSchema,
    purpose: ArtifactSelectInputSchema.shape.purpose,
  })
  .strict()

export const ArtifactSelectReferenceOutputSchema = z
  .object({
    artifact_transport_version: z.literal(2),
    selection: ArtifactSelectOutputSchema,
    artifact_selection_ref: ArtifactSelectionReferenceSchema,
  })
  .strict()
export type ArtifactSelectReferenceInput = z.infer<typeof ArtifactSelectReferenceInputSchema>
export type ArtifactSelectReferenceOutput = z.infer<typeof ArtifactSelectReferenceOutputSchema>
export type ArtifactReadInput = z.infer<typeof ArtifactReadInputSchema>
export type ArtifactReadRequest = z.input<typeof ArtifactReadInputSchema>
export type ArtifactReadReferenceInput = z.infer<typeof ArtifactReadReferenceInputSchema>
export type ArtifactReadChunk = z.infer<typeof ArtifactReadChunkSchema>
export type ArtifactReadReferenceChunk = z.infer<typeof ArtifactReadReferenceChunkSchema>
