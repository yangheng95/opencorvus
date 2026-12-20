import { z } from "zod"
import {
  ArtifactReadLocatorSchema,
  type ArtifactReadLocator,
  artifactReadLocatorKey,
  ArtifactCatalogValueSchema,
  EngineArtifactLocatorSchema,
} from "./locator.js"
import { ArtifactSchemaLimits, ArtifactIdentifierSchema, ArtifactProducerSchema } from "../artifact-producer.js"

export const ArtifactConsumptionProvenanceFields = {
  observed_artifact_locators: z.array(ArtifactReadLocatorSchema).max(ArtifactSchemaLimits.publishResources).default([]),
  source_artifact_locators: z.array(ArtifactReadLocatorSchema).max(ArtifactSchemaLimits.publishResources).default([]),
} as const

export function refineArtifactConsumptionProvenance(
  value: {
    observed_artifact_locators: ArtifactReadLocator[]
    source_artifact_locators: ArtifactReadLocator[]
  },
  context: z.RefinementCtx,
) {
  const observed = new Set<string>()
  for (const [index, locator] of value.observed_artifact_locators.entries()) {
    const key = artifactReadLocatorKey(locator)
    if (observed.has(key)) {
      context.addIssue({
        code: "custom",
        path: ["observed_artifact_locators", index],
        message: "observed Artifact locators must be unique exact identities",
      })
    }
    observed.add(key)
  }
  const sources = new Set<string>()
  for (const [index, locator] of value.source_artifact_locators.entries()) {
    const key = artifactReadLocatorKey(locator)
    if (sources.has(key)) {
      context.addIssue({
        code: "custom",
        path: ["source_artifact_locators", index],
        message: "source Artifact locators must be unique exact identities",
      })
    }
    if (!observed.has(key)) {
      context.addIssue({
        code: "custom",
        path: ["source_artifact_locators", index],
        message: "source Artifact locator must be a member of observed_artifact_locators",
      })
    }
    sources.add(key)
  }
}

export const ArtifactConsumptionProvenanceSchema = z
  .object(ArtifactConsumptionProvenanceFields)
  .strict()
  .superRefine(refineArtifactConsumptionProvenance)

export const CrossTaskArtifactImportSchema = z
  .object({
    source_task_id: ArtifactIdentifierSchema,
    locator: ArtifactReadLocatorSchema,
  })
  .strict()

export const CrossTaskArtifactImportListSchema = z
  .array(CrossTaskArtifactImportSchema)
  .max(ArtifactSchemaLimits.filterValues)
  .superRefine((imports, context) => {
    const identities = new Set<string>()
    for (const [index, item] of imports.entries()) {
      const identity = `${item.source_task_id}\u0000${artifactReadLocatorKey(item.locator)}`
      if (identities.has(identity)) {
        context.addIssue({
          code: "custom",
          path: [index],
          message: "cross-Task Artifact imports must be unique exact source locators",
        })
      }
      identities.add(identity)
    }
  })

export const CrossTaskArtifactSourceSchema = z
  .object({
    authority: z.literal("task_artifact"),
    source_task_id: ArtifactIdentifierSchema,
    locator: ArtifactReadLocatorSchema,
  })
  .strict()

export const CrossTaskArtifactSourceListSchema = z
  .array(CrossTaskArtifactSourceSchema)
  .max(ArtifactSchemaLimits.filterValues)
  .superRefine((sources, context) => {
    const identities = new Set<string>()
    for (const [index, source] of sources.entries()) {
      const identity = `${source.authority}\u0000${source.source_task_id}\u0000${artifactReadLocatorKey(source.locator)}`
      if (identities.has(identity)) {
        context.addIssue({
          code: "custom",
          path: [index],
          message: "cross-Task Artifact sources must be unique exact authorities",
        })
      }
      identities.add(identity)
    }
  })

export const EngineArtifactImportSourceSchema = z
  .object({
    source_task_id: ArtifactIdentifierSchema,
    source_locator: ArtifactReadLocatorSchema,
    source_kind: ArtifactCatalogValueSchema,
    source_producer: ArtifactProducerSchema.nullable(),
    source_provenance: ArtifactConsumptionProvenanceSchema,
  })
  .strict()

export const EngineArtifactImportLineageSchema = EngineArtifactImportSourceSchema.extend({
  // Retained source facts from earlier imports, nearest first. Absence supplies
  // no earlier authority; it does not make a Mission producer an original author.
  prior_imports: z.array(EngineArtifactImportSourceSchema).min(1).optional(),
})

export const CrossTaskArtifactImportMappingSchema = z
  .object({
    source_task_id: ArtifactIdentifierSchema,
    source_locator: ArtifactReadLocatorSchema,
    imported_locator: EngineArtifactLocatorSchema,
  })
  .strict()
export type CrossTaskArtifactImport = z.infer<typeof CrossTaskArtifactImportSchema>
export type CrossTaskArtifactSource = z.infer<typeof CrossTaskArtifactSourceSchema>
export type EngineArtifactImportLineage = z.infer<typeof EngineArtifactImportLineageSchema>
export type EngineArtifactImportSource = z.infer<typeof EngineArtifactImportSourceSchema>
export type CrossTaskArtifactImportMapping = z.infer<typeof CrossTaskArtifactImportMappingSchema>
export type ArtifactConsumptionProvenance = z.infer<typeof ArtifactConsumptionProvenanceSchema>
