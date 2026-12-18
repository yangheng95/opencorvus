import {
  ArtifactReadLocatorSchema,
  ArtifactSHA256Schema,
  EngineArtifactEnvelopeSchema,
  type EngineArtifactEnvelope,
} from "@opencorvus-ai/plugin"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

const EvolutionInstalledPackageRevisionSchema = z
  .object({
    installationScope: z.enum(["project", "global"]),
    projectDirectory: z.string().min(1).nullable(),
    namespace: z.string().min(1),
    id: z.string().min(1),
    version: z.string().min(1).nullable(),
    packageDigest: ArtifactSHA256Schema,
    targetRoot: z.string().min(1),
  })
  .strict()

const EvolutionManagerMutationReceiptSchema = z.discriminatedUnion("operation", [
  z
    .object({ operation: z.literal("installed"), before: z.null(), after: EvolutionInstalledPackageRevisionSchema })
    .strict(),
  z
    .object({
      operation: z.enum(["unchanged", "replaced", "restored"]),
      before: EvolutionInstalledPackageRevisionSchema,
      after: EvolutionInstalledPackageRevisionSchema,
    })
    .strict(),
])

const EvolutionMutationAuthorizationSchema = z
  .object({
    project_id: z.string().min(1),
    task_id: z.string().min(1),
    session_id: z.string().min(1),
    message_id: z.string().min(1),
    message_sha256: ArtifactSHA256Schema,
    time_created: z.number().int().nonnegative(),
  })
  .strict()

const EvolutionInstallableTargetSchema = z.discriminatedUnion("scope", [
  z
    .object({
      scope: z.literal("project"),
      project_id: z.string().min(1),
      project_directory: z.string().min(1),
      namespace: z.string().min(1),
      id: z.string().min(1),
    })
    .strict(),
  z
    .object({
      scope: z.literal("global"),
      project_id: z.null(),
      project_directory: z.null(),
      namespace: z.string().min(1),
      id: z.string().min(1),
    })
    .strict(),
])

/** Historical OCV2 baseline receipt schema retained solely for reading `expert_squad_mutation_receipt`. */
export const EvolutionPromotionReceiptSchema = z
  .object({
    operation: z.enum(["promotion", "restoration", "feedback_revision"]),
    authorization: EvolutionMutationAuthorizationSchema,
    target: EvolutionInstallableTargetSchema,
    expected_current_digest: ArtifactSHA256Schema,
    before_digest: ArtifactSHA256Schema,
    after_digest: ArtifactSHA256Schema,
    evidence: z.array(ArtifactReadLocatorSchema).min(1),
    manager_receipt: EvolutionManagerMutationReceiptSchema,
  })
  .strict()
  .superRefine((value, context) => {
    const expectedManagerOperation = value.operation === "restoration" ? "restored" : "replaced"
    if (value.manager_receipt.operation !== expectedManagerOperation)
      context.addIssue({
        code: "custom",
        path: ["manager_receipt", "operation"],
        message: `${value.operation} requires the exact ${expectedManagerOperation} Manager receipt`,
      })
    if (
      value.manager_receipt.before?.packageDigest !== value.before_digest ||
      value.manager_receipt.after.packageDigest !== value.after_digest ||
      value.expected_current_digest !== value.before_digest
    )
      context.addIssue({
        code: "custom",
        path: ["manager_receipt"],
        message: "promotion receipt digests must equal the atomic Manager mutation facts",
      })
    const managerIdentity = value.manager_receipt.after
    if (
      managerIdentity.installationScope !== value.target.scope ||
      managerIdentity.projectDirectory !== value.target.project_directory ||
      managerIdentity.namespace !== value.target.namespace ||
      managerIdentity.id !== value.target.id ||
      value.manager_receipt.before?.installationScope !== value.target.scope ||
      value.manager_receipt.before?.projectDirectory !== value.target.project_directory ||
      value.manager_receipt.before?.namespace !== value.target.namespace ||
      value.manager_receipt.before?.id !== value.target.id
    )
      context.addIssue({
        code: "custom",
        path: ["manager_receipt"],
        message: "promotion receipt Manager identities must equal the exact installable target",
      })
  })

export type EvolutionPromotionReceipt = z.infer<typeof EvolutionPromotionReceiptSchema>

export const EvolutionMutationReceiptIdentityConflictError = NamedError.create(
  "EvolutionMutationReceiptIdentityConflictError",
  z.object({ artifactID: z.string() }),
)

export type ExpertSquadMutationReceiptProjection = {
  artifactID: string
  taskID: string
  kind: string
  payload: unknown
}
type ManagerEnvelope = EngineArtifactEnvelope & {
  producer: Extract<EngineArtifactEnvelope["producer"], { owner_kind: "core" }>
}

/** Pure validation shared by the original Artifact writer and versioned migration.
 * Imported reports describe a source commit; they never authorize another one. */
export function parseExpertSquadMutationReceiptProjection(
  input: ExpertSquadMutationReceiptProjection,
): { envelope: ManagerEnvelope; receipt: EvolutionPromotionReceipt } | undefined {
  const raw = input.payload
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const value = raw as Record<string, unknown>
  if (Object.hasOwn(value, "import_lineage")) return undefined
  const producer = value.producer
  if (!producer || typeof producer !== "object" || Array.isArray(producer)) return undefined
  const identity = producer as Record<string, unknown>
  if (
    value.artifact_type !== "evolution-lab/promotion-receipt" ||
    identity.owner_kind !== "core" ||
    identity.component_id !== "expert-squad-package-manager"
  )
    return undefined
  const envelope = EngineArtifactEnvelopeSchema.safeParse(raw)
  const receipt = envelope.success ? EvolutionPromotionReceiptSchema.safeParse(envelope.data.payload) : undefined
  if (
    input.kind !== "expert_output" ||
    !envelope.success ||
    envelope.data.schema_version !== 1 ||
    !receipt?.success ||
    receipt.data.authorization.task_id !== input.taskID ||
    identity.operation_id !== receipt.data.authorization.message_id
  )
    throw new EvolutionMutationReceiptIdentityConflictError({ artifactID: input.artifactID })
  return { envelope: raw as ManagerEnvelope, receipt: receipt.data }
}
