import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { MulticaOpenCorvusMappingSchema } from "@/expert-squad/multica-import"
import { BASE_EXPERT_SQUAD_ID } from "@/expert-squad/builtin"
import { PackageUpdateClient } from "@/package-update/client"
import { ExpertSquadIDSchema, ExpertSquadNamespaceSchema } from "@/expert-squad/id"
import { ExpertSquadVersionSchema } from "@/expert-squad/version"
import { Identifier } from "@/id/id"
import { decimalCursor } from "../query-schema"

export const ExpertSquadPackageError = NamedError.create(
  "ExpertSquadPackageError",
  z.object({
    message: z.string(),
  }),
)

export const MutationRecoveryQuery = z
  .object({
    id: ExpertSquadIDSchema,
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    occurrenceID: z.string().uuid().optional(),
    cursor: z.string().uuid().optional(),
    byteOffset: decimalCursor(z.number().int().min(0)).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.byteOffset !== undefined && value.occurrenceID === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["byteOffset"],
        message: "byteOffset requires occurrenceID",
      })
    }
    if (value.occurrenceID !== undefined && value.cursor !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["cursor"],
        message: "cursor cannot be combined with occurrenceID",
      })
    }
  })
export const MutationRecoveryResponse = z.union([
  z.object({
    entries: z.array(
      z.object({
        occurrenceID: z.string(),
        disposition: z.enum(["commit_receipt_unavailable", "committed_revision_changed"]),
        preservation: z.enum(["complete", "pending"]),
        targetEvidence: z.literal("observed_at_preservation"),
        originalMutationAfter: z.literal("unverified"),
        timeCreated: z.number(),
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
  z.object({
    occurrenceID: z.string(),
    totalBytes: z.number(),
    byteOffset: z.number(),
    dataBase64: z.string(),
    nextByteOffset: z.number().nullable(),
  }),
])

export const ImportFolderInput = z
  .object({
    sourceDirectory: z.string().min(1),
    expectedCurrentPackageDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
  })
  .strict()

export const ValidateFolderInput = z
  .object({
    sourceDirectory: z.string().min(1),
  })
  .strict()

export const ImportFileInput = z
  .object({
    archiveBase64: z.string().min(1),
    filename: z.string().min(1).optional(),
    expectedCurrentPackageDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
  })
  .strict()

export const ImportExactFileInput = ImportFileInput.extend({
  expectedNamespace: ExpertSquadNamespaceSchema,
  expectedID: ExpertSquadIDSchema,
  expectedVersion: ExpertSquadVersionSchema,
  expectedPackageDigest: z.string().regex(/^[a-f0-9]{64}$/),
})

export const ExportInput = z
  .object({
    id: ExpertSquadIDSchema,
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
  })
  .strict()

export const ReleasePayloadInput = z.object({}).strict()

export const CatalogQuery = z.strictObject({
  sessionID: Identifier.schema("session")
    .optional()
    .meta({ description: "Optional root or child session id for session-effective expert-squad catalog view" }),
})

export const InstallPayloadInput = z
  .object({
    id: ExpertSquadIDSchema,
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
  })
  .strict()

export const UpdateInput = z
  .object({
    id: ExpertSquadIDSchema,
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    source: PackageUpdateClient.Source,
    expectedCurrentPackageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

export const UninstallInput = z
  .object({
    id: ExpertSquadIDSchema,
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    replacementID: z.literal(BASE_EXPERT_SQUAD_ID),
  })
  .strict()

export const MulticaPreviewInput = z
  .object({
    squadID: z.string().uuid(),
    mapping: MulticaOpenCorvusMappingSchema,
  })
  .strict()

const InstalledPackageRevision = z
  .object({
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    projectDirectory: z.string().nullable(),
    namespace: z.string(),
    id: z.string(),
    version: z
      .string()
      .nullable()
      .describe("Manifest version of the package bytes present at targetRoot after the operation."),
    packageDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .describe("Canonical digest of the package bytes present at targetRoot after the operation."),
    targetRoot: z.string(),
  })
  .strict()

export const PackageMutationReceipt = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("installed"), before: z.null(), after: InstalledPackageRevision }).strict(),
  z
    .object({ operation: z.literal("unchanged"), before: InstalledPackageRevision, after: InstalledPackageRevision })
    .strict(),
  z
    .object({ operation: z.literal("replaced"), before: InstalledPackageRevision, after: InstalledPackageRevision })
    .strict(),
  z
    .object({ operation: z.literal("restored"), before: InstalledPackageRevision, after: InstalledPackageRevision })
    .strict(),
])

export const ReleasePayloadResult = z.object({
  installed: z.array(PackageMutationReceipt),
  skipped: z.array(PackageMutationReceipt),
})

const PayloadMarketAgent = z
  .object({
    id: z.string(),
    label: z.string(),
    description: z.string().optional(),
    base_role: z.string(),
  })
  .strict()

export const PayloadMarketItem = z
  .object({
    namespace: z.string(),
    id: z.string(),
    name: z.string(),
    label: z.string(),
    description: z.string().optional(),
    version: z.string(),
    product_pillars: z
      .array(z.enum(["code", "work"]))
      .min(1)
      .max(2),
    package_digest: z.string().regex(/^[a-f0-9]{64}$/),
    selector_summary: z.string(),
    agents: z.array(PayloadMarketAgent),
    skill_count: z.number().int().nonnegative(),
    tool_count: z.number().int().nonnegative(),
    mcp_count: z.number().int().nonnegative(),
    installations: z.array(
      z
        .object({
          installation_scope: ExpertSquadPackageLocations.InstallationScopeSchema,
          installed_version: z.string().nullable(),
          installed_package_digest: z.string().regex(/^[a-f0-9]{64}$/),
          update_available: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict()

const PayloadMarketIndexItem = z
  .object({
    namespace: z.string().min(1).max(160),
    id: z.string().min(1).max(160),
    name: z.string().min(1).max(160),
    label: z.string().min(1).max(160),
    description: z.string().min(1).max(1_000).optional(),
    version: z.string().min(1).max(80),
    product_pillars: z
      .array(z.enum(["code", "work"]))
      .min(1)
      .max(2),
    installation_scopes: z.array(ExpertSquadPackageLocations.InstallationScopeSchema).max(2),
  })
  .strict()
export const PayloadMarketPage = z
  .object({
    catalog_revision: z.string().regex(/^[a-f0-9]{64}$/),
    entries: z.array(PayloadMarketIndexItem).max(20),
    next_cursor: z.string().nullable(),
    total_count: z.number().int().nonnegative(),
  })
  .strict()
export const InstallPayloadResult = PackageMutationReceipt
export const UpdateResult = z
  .object({
    source: PackageUpdateClient.Source,
    receipt: PackageMutationReceipt,
  })
  .strict()
export const UninstallResult = z
  .object({
    namespace: z.string(),
    id: z.string(),
    targetRoot: z.string(),
    installationScope: ExpertSquadPackageLocations.InstallationScopeSchema,
    replacementID: z.literal(BASE_EXPERT_SQUAD_ID),
    replacedReferences: z
      .object({
        global: z.number().int().nonnegative(),
        projects: z.number().int().nonnegative(),
        sessions: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict()

export const ExportResult = z.object({
  namespace: z.string(),
  id: z.string(),
  version: z.string(),
  packageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  filename: z.string(),
  archiveBase64: z.string(),
  archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
  fileCount: z.number().int().nonnegative(),
})
