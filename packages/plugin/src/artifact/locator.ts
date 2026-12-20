import { serializeLocator } from "../serialize-locator.js"
import { z } from "zod"
import { ArtifactSchemaLimits, ArtifactIdentifierSchema, ArtifactSHA256Schema } from "../artifact-producer.js"
import { TaskArtifactSnapshotIdentitySchema, TaskArtifactRefSchema } from "../task-artifact.js"
import { randomBytes } from "node:crypto"

export const artifactReadLocatorKey: (locator: EvidenceLocator | EvidenceLocatorInput) => string = serializeLocator

export const EngineArtifactTypeSchema = z
  .string()
  .max(ArtifactSchemaLimits.artifactTypeLength)
  .regex(
    /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*$/,
    "must be a lowercase namespaced type in <expert-squad-id>/<artifact-name> form",
  )

export const ArtifactCatalogValueSchema = z.string().min(1).max(ArtifactSchemaLimits.catalogValueLength)
export const ArtifactExactLabelSchema = z.string().min(1).max(ArtifactSchemaLimits.storedLabelLength)
export const ArtifactFilterValuesSchema = <T extends z.ZodType>(value: T) =>
  z.array(value).min(1).max(ArtifactSchemaLimits.filterValues)

export const EngineArtifactLocatorSchema = z
  .object({
    source: z.literal("engine_artifact"),
    artifact_id: ArtifactIdentifierSchema,
    catalog_revision: z.number().int().positive(),
    expected_sha256: ArtifactSHA256Schema,
  })
  .strict()

export const TaskArtifactSnapshotLocatorSchema = z
  .object({
    source: z.literal("task_artifact_snapshot"),
    snapshot: TaskArtifactSnapshotIdentitySchema,
  })
  .strict()

export const TaskArtifactResourceLocatorSchema = z
  .object({
    source: z.literal("task_artifact_resource"),
    ref: TaskArtifactRefSchema,
  })
  .strict()

/**
 * Model-facing locator primitives.
 *
 * A content digest, byte count, and media type are Host-owned facts derived
 * from the exact catalog revision or snapshot manifest entry, so the model
 * never restates them: transcribing 64 hexadecimal characters truncates
 * instead of verifying, and the copy proves nothing the exact revision does
 * not already prove. The Host stamps every derived field while resolving these
 * inputs into the durable unions above, which keep their complete digests.
 */
export const EngineArtifactLocatorInputSchema = EngineArtifactLocatorSchema.omit({
  expected_sha256: true,
})

export const TaskArtifactResourceLocatorInputSchema = z
  .object({
    source: z.literal("task_artifact_resource"),
    ref: TaskArtifactRefSchema.omit({ media_type: true, bytes: true, sha256: true }),
  })
  .strict()

export const ArtifactLocatorSchema = z.discriminatedUnion("source", [
  EngineArtifactLocatorSchema,
  TaskArtifactSnapshotLocatorSchema,
])

export const ArtifactReadLocatorSchema = z.discriminatedUnion("source", [
  EngineArtifactLocatorSchema,
  TaskArtifactSnapshotLocatorSchema,
  TaskArtifactResourceLocatorSchema,
])

function refineUniqueLocatorList(
  locators: readonly (EvidenceLocator | EvidenceLocatorInput)[],
  context: z.RefinementCtx,
  subject: string,
) {
  const seen = new Set<string>()
  locators.forEach((locator, index) => {
    const identity = artifactReadLocatorKey(locator)
    if (seen.has(identity)) {
      context.addIssue({
        code: "custom",
        path: [index],
        message: `Duplicate ${subject} locator: ${identity}`,
      })
    }
    seen.add(identity)
  })
}

export const ArtifactReadLocatorListSchema = z
  .array(ArtifactReadLocatorSchema)
  .superRefine((locators, context) => refineUniqueLocatorList(locators, context, "Artifact read"))

export const ArtifactReadLocatorInputSchema = z.discriminatedUnion("source", [
  EngineArtifactLocatorInputSchema,
  TaskArtifactSnapshotLocatorSchema,
  TaskArtifactResourceLocatorInputSchema,
])

export const ArtifactReadLocatorInputListSchema = z
  .array(ArtifactReadLocatorInputSchema)
  .superRefine((locators, context) => refineUniqueLocatorList(locators, context, "Artifact read"))

function artifactReference(prefix: "al" | "ar" | "as"): string {
  return `${prefix}_${randomBytes(12).toString("base64url")}`
}

export const ArtifactLocatorReferenceSchema = z
  .string()
  .regex(/^al_[A-Za-z0-9_-]{16}$/)
  .describe("Host-minted reference to one exact locator emitted earlier in this Session Turn.")

export const ArtifactReadReferenceSchema = z
  .string()
  .regex(/^ar_[A-Za-z0-9_-]{16}$/)
  .describe("Host-minted reference to persisted complete-read facts for one exact locator in this Session Turn.")

export const ArtifactSelectionReferenceSchema = z
  .string()
  .regex(/^as_[A-Za-z0-9_-]{16}$/)
  .describe("Host-minted reference to one persisted semantic Artifact selection in this Session Turn.")

export function mintArtifactLocatorReference(): string {
  return ArtifactLocatorReferenceSchema.parse(artifactReference("al"))
}

export function mintArtifactReadReference(): string {
  return ArtifactReadReferenceSchema.parse(artifactReference("ar"))
}

export const ArtifactSelectInputSchema = z
  .object({
    locator: ArtifactReadLocatorSchema,
    purpose: z
      .string()
      .trim()
      .min(1)
      .max(ArtifactSchemaLimits.catalogValueLength)
      .describe("Concise semantic role this exact completely read Artifact plays in the current consumer output."),
  })
  .strict()

export const ArtifactSelectOutputSchema = ArtifactSelectInputSchema

export function mintArtifactSelectionReference(): string {
  return ArtifactSelectionReferenceSchema.parse(artifactReference("as"))
}

const EvidenceIdentitySchema = z.string().trim().min(1).max(ArtifactSchemaLimits.catalogValueLength)

export const SessionEvidenceLocatorSchema = z
  .object({
    source: z.literal("session"),
    session_id: EvidenceIdentitySchema,
  })
  .strict()

export const SessionMessageEvidenceLocatorSchema = z
  .object({
    source: z.literal("session_message"),
    session_id: EvidenceIdentitySchema.describe(
      "Exact producing Session ID for message_id; do not substitute the current caller Session unless it produced that Message.",
    ),
    message_id: EvidenceIdentitySchema.describe("Exact Message ID stored in the paired session_id."),
  })
  .strict()

export const GoalRevisionEvidenceLocatorSchema = z
  .object({
    source: z.literal("goal_revision"),
    goal_id: EvidenceIdentitySchema,
  })
  .strict()

export const CoordinationRequestEvidenceLocatorSchema = z
  .object({
    source: z.literal("coordination_request"),
    request_id: EvidenceIdentitySchema,
  })
  .strict()

/**
 * The only model-visible durable-evidence pointer family.
 *
 * Filesystem evidence is represented by a verified Task Artifact snapshot or
 * resource locator. Arbitrary paths and display strings are intentionally not
 * evidence identities.
 */
export const EvidenceLocatorSchema = z.discriminatedUnion("source", [
  EngineArtifactLocatorSchema,
  TaskArtifactSnapshotLocatorSchema,
  TaskArtifactResourceLocatorSchema,
  SessionEvidenceLocatorSchema,
  SessionMessageEvidenceLocatorSchema,
  GoalRevisionEvidenceLocatorSchema,
  CoordinationRequestEvidenceLocatorSchema,
])

export const EvidenceLocatorListSchema = z
  .array(EvidenceLocatorSchema)
  .superRefine((locators, context) => refineUniqueLocatorList(locators, context, "evidence"))

export const EvidenceLocatorInputSchema = z.discriminatedUnion("source", [
  EngineArtifactLocatorInputSchema,
  TaskArtifactSnapshotLocatorSchema,
  TaskArtifactResourceLocatorInputSchema,
  SessionEvidenceLocatorSchema,
  SessionMessageEvidenceLocatorSchema,
  GoalRevisionEvidenceLocatorSchema,
  CoordinationRequestEvidenceLocatorSchema,
])

export const EvidenceLocatorInputListSchema = z
  .array(EvidenceLocatorInputSchema)
  .superRefine((locators, context) => refineUniqueLocatorList(locators, context, "evidence"))
export type EngineArtifactLocator = z.infer<typeof EngineArtifactLocatorSchema>
export type TaskArtifactSnapshotLocator = z.infer<typeof TaskArtifactSnapshotLocatorSchema>
export type TaskArtifactResourceLocator = z.infer<typeof TaskArtifactResourceLocatorSchema>
export type ArtifactLocator = z.infer<typeof ArtifactLocatorSchema>
export type ArtifactReadLocator = z.infer<typeof ArtifactReadLocatorSchema>
export type ArtifactLocatorReference = z.infer<typeof ArtifactLocatorReferenceSchema>
export type ArtifactReadReference = z.infer<typeof ArtifactReadReferenceSchema>
export type ArtifactSelectionReference = z.infer<typeof ArtifactSelectionReferenceSchema>
export type ArtifactSelectInput = z.infer<typeof ArtifactSelectInputSchema>
export type ArtifactSelectOutput = z.infer<typeof ArtifactSelectOutputSchema>
export type SessionEvidenceLocator = z.infer<typeof SessionEvidenceLocatorSchema>
export type SessionMessageEvidenceLocator = z.infer<typeof SessionMessageEvidenceLocatorSchema>
export type GoalRevisionEvidenceLocator = z.infer<typeof GoalRevisionEvidenceLocatorSchema>
export type CoordinationRequestEvidenceLocator = z.infer<typeof CoordinationRequestEvidenceLocatorSchema>
export type EvidenceLocator = z.infer<typeof EvidenceLocatorSchema>
export type EvidenceLocatorInput = z.infer<typeof EvidenceLocatorInputSchema>
export type ArtifactReadLocatorInput = z.infer<typeof ArtifactReadLocatorInputSchema>
