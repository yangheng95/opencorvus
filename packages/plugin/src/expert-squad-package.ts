import {
  ExpertSquadIDSchema,
  ExpertSquadNamespaceSchema,
  ExpertSquadVersionSchema,
  ExpertSquadManifestV2Schema,
} from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import { z } from "zod"
import { ProjectRelativePathSchema } from "./project-path.js"
import { TaskArtifactResourceSetLocatorSchema } from "./task-artifact.js"

const SHA256Schema = z.string().regex(/^[a-f0-9]{64}$/)

export const ExpertSquadPackageRevisionSchema = z
  .object({
    package_digest: SHA256Schema,
  })
  .strict()

export const ExpertSquadPackageCommitSubtreeSchema = z
  .object({
    source_commit: z.union([z.string().regex(/^[0-9a-f]{40}$/), z.string().regex(/^[0-9a-f]{64}$/)]),
    package_root: ProjectRelativePathSchema,
  })
  .strict()

export const MaterializedExpertSquadPackageSchema = z
  .object({
    resource_set: TaskArtifactResourceSetLocatorSchema,
    package_digest: SHA256Schema,
    namespace: ExpertSquadNamespaceSchema,
    id: ExpertSquadIDSchema,
    version: ExpertSquadVersionSchema,
  })
  .strict()

export const PreparedExpertSquadCandidateSchema = MaterializedExpertSquadPackageSchema.extend({
  package_root: ProjectRelativePathSchema,
}).strict()

export const InspectedExpertSquadPackageSchema = MaterializedExpertSquadPackageSchema.omit({ resource_set: true })
  .extend({
    manifest: ExpertSquadManifestV2Schema,
    skill_closures: z.array(
      z
        .object({
          source: ProjectRelativePathSchema,
          files: z.array(ProjectRelativePathSchema),
        })
        .strict(),
    ),
    files: z.array(
      z
        .object({
          path: ProjectRelativePathSchema,
          sha256: SHA256Schema,
          bytes: z.number().int().nonnegative(),
          utf8_text: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict()

  .superRefine((value, context) => {
    for (const key of ["namespace", "id", "version"] as const) {
      if (value[key] !== value.manifest[key]) {
        context.addIssue({ code: "custom", path: [key], message: "Identity must match the package manifest" })
      }
    }
  })

export const ValidatedExpertSquadPackageSchema = InspectedExpertSquadPackageSchema.safeExtend({
  resource_set: TaskArtifactResourceSetLocatorSchema,
}).strict()

export type ExpertSquadPackageHost = Readonly<{
  inspectRevision(input: {
    revision: z.infer<typeof ExpertSquadPackageRevisionSchema>
  }): Promise<z.infer<typeof InspectedExpertSquadPackageSchema>>
  prepareCandidate(input: {
    revision: z.infer<typeof ExpertSquadPackageRevisionSchema>
  }): Promise<z.infer<typeof PreparedExpertSquadCandidateSchema>>
  publishCommitSubtree(
    input: z.infer<typeof ExpertSquadPackageCommitSubtreeSchema>,
  ): Promise<z.infer<typeof MaterializedExpertSquadPackageSchema>>
  validateResourceSet(input: {
    resource_set: z.infer<typeof TaskArtifactResourceSetLocatorSchema>
  }): Promise<z.infer<typeof ValidatedExpertSquadPackageSchema>>
}>
